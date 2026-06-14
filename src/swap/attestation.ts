import {
  CIRCLE_IRIS_API,
  BASE_DOMAIN,
  ATTESTATION_POLL_INTERVAL_MS,
  ATTESTATION_TIMEOUT_MS,
} from "./config.js";

export interface AttestedMessage {
  /** Raw CCTP message bytes (0x-prefixed hex). */
  message: string;
  /** Concatenated attester signature(s) (0x-prefixed hex). */
  attestation: string;
  eventNonce?: string;
}

interface IrisMessage {
  attestation?: string;
  message?: string;
  eventNonce?: string;
}

interface IrisResponse {
  messages?: IrisMessage[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Polls Circle's Iris API for the attestation of a Base burn tx. With CCTP V1 the attestation only
 * becomes available after Base reaches hard finality, so this can take ~13-19 minutes.
 */
export async function fetchAttestation(txHash: string): Promise<AttestedMessage> {
  const url = `${CIRCLE_IRIS_API}/v1/messages/${BASE_DOMAIN}/${txHash}`;
  const deadline = Date.now() + ATTESTATION_TIMEOUT_MS;
  const startedAt = Date.now();
  let attempt = 0;

  console.log(`[attest] Polling Circle for attestation: ${url}`);

  while (Date.now() < deadline) {
    attempt++;
    const elapsedMin = ((Date.now() - startedAt) / 60_000).toFixed(1);

    try {
      const res = await fetch(url);

      if (res.status === 404) {
        console.log(`[attest] ${elapsedMin}m — burn not yet indexed by Circle...`);
      } else if (res.ok) {
        const data = (await res.json()) as IrisResponse;
        const msg = data.messages?.[0];
        if (msg?.message && msg.attestation && msg.attestation !== "PENDING") {
          console.log(`[attest] Attestation ready after ${elapsedMin}m (nonce ${msg.eventNonce ?? "?"})`);
          return { message: msg.message, attestation: msg.attestation, eventNonce: msg.eventNonce };
        }
        console.log(`[attest] ${elapsedMin}m — attestation pending (awaiting Base finality)...`);
      } else {
        console.warn(`[attest] ${elapsedMin}m — HTTP ${res.status} from Iris`);
      }
    } catch (err: any) {
      console.warn(`[attest] ${elapsedMin}m — fetch error: ${err?.message ?? err}`);
    }

    await sleep(ATTESTATION_POLL_INTERVAL_MS);
  }

  throw new Error(`Timed out after ${(ATTESTATION_TIMEOUT_MS / 60_000).toFixed(0)}m waiting for CCTP attestation (tx ${txHash})`);
}
