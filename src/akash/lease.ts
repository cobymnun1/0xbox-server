import { JwtTokenManager, manifestToSortedJSON } from "@akashnetwork/chain-sdk";
import type { ChainSDK } from "./sdk.js";
import { getAminoWallet } from "./sdk.js";
import { LEASE_POLL_INTERVAL_MS, LEASE_POLL_MAX_ATTEMPTS } from "../config.js";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function disableTlsVerification() {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0") {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  }
}

async function makeJwt(): Promise<string> {
  const wallet = await getAminoWallet();
  const [{ address }] = await wallet.getAccounts();
  const tm = new JwtTokenManager(wallet);
  const now = Math.floor(Date.now() / 1000);
  const iatSkew = 365 * 24 * 3600;

  return tm.generateToken({
    iss: address,
    exp: now + 3600,
    iat: now - iatSkew,
    nbf: now - iatSkew,
    version: "v1",
    leases: { access: "full" },
  });
}

export async function createLease(
  sdk: ChainSDK,
  bidId: any,
): Promise<string> {
  console.log(`[lease] Creating lease for provider=${bidId.provider} dseq=${bidId.dseq}...`);

  try {
    await sdk.akash.market.v1beta5.createLease(
      { bidId },
      {
        fee: {
          amount: [{ denom: "uakt", amount: "25000" }],
          gas: "500000",
        },
      },
    );
    console.log("[lease] Lease created on-chain.");
  } catch (err: any) {
    console.error(`[lease] ERROR creating lease: ${err.message}`);
    throw err;
  }

  console.log("[lease] Looking up provider host URI...");
  const providerInfo = await sdk.akash.provider.v1beta4.getProvider({
    owner: bidId.provider,
  });
  const providerHostUri = (providerInfo as any).provider.hostUri;
  console.log(`[lease] Provider URI: ${providerHostUri}`);

  return providerHostUri;
}

export async function sendManifest(
  providerHostUri: string,
  dseq: number,
  groups: any,
): Promise<void> {
  disableTlsVerification();
  const token = await makeJwt();
  const url = `${providerHostUri}/deployment/${dseq}/manifest`;
  const body = manifestToSortedJSON(groups);

  console.log(`[manifest] Sending manifest to provider...`);
  console.log(`[manifest] URL: ${url}`);

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`[manifest] ERROR: Provider rejected manifest (HTTP ${res.status}): ${text}`);
    throw new Error(`Manifest PUT failed (${res.status}): ${text}`);
  }

  console.log("[manifest] Manifest accepted by provider.");
}

export interface LeaseStatus {
  ready: boolean;
  services: Record<string, any>;
  forwardedPorts: Record<string, any>;
}

export async function waitForLeaseReady(
  providerHostUri: string,
  dseq: number,
  gseq: number,
  oseq: number,
): Promise<LeaseStatus> {
  const totalWaitSec = (LEASE_POLL_INTERVAL_MS * LEASE_POLL_MAX_ATTEMPTS) / 1000;
  console.log(`[lease-wait] Waiting for container to start (polling every ${LEASE_POLL_INTERVAL_MS / 1000}s, max ${totalWaitSec}s)...`);

  for (let i = 1; i <= LEASE_POLL_MAX_ATTEMPTS; i++) {
    await sleep(LEASE_POLL_INTERVAL_MS);

    try {
      disableTlsVerification();
      const token = await makeJwt();
      const url = `${providerHostUri}/lease/${dseq}/${gseq}/${oseq}/status`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        console.log(`[lease-wait] Poll ${i}/${LEASE_POLL_MAX_ATTEMPTS}: HTTP ${res.status} — not ready`);
        continue;
      }

      const status = (await res.json()) as any;
      const services = status.services ?? {};
      const serviceNames = Object.keys(services);

      if (serviceNames.length === 0) {
        console.log(`[lease-wait] Poll ${i}/${LEASE_POLL_MAX_ATTEMPTS}: no services reported yet`);
        continue;
      }

      const allReady = Object.values(services).every(
        (svc: any) => svc.available > 0,
      );

      if (allReady) {
        console.log(`[lease-wait] Container is READY!`);
        for (const [name, svc] of Object.entries(services)) {
          const s = svc as any;
          console.log(`[lease-wait]   Service "${name}": available=${s.available} total=${s.total} uris=${JSON.stringify(s.uris ?? [])}`);
        }
        return {
          ready: true,
          services,
          forwardedPorts: status.forwarded_ports ?? {},
        };
      }

      const readiness = serviceNames.map((n) => `${n}=${(services[n] as any).available ?? 0}/${(services[n] as any).total ?? "?"}`);
      console.log(`[lease-wait] Poll ${i}/${LEASE_POLL_MAX_ATTEMPTS}: services starting... (${readiness.join(", ")})`);
    } catch (err: any) {
      console.log(`[lease-wait] Poll ${i}/${LEASE_POLL_MAX_ATTEMPTS}: error — ${err.message}`);
    }
  }

  throw new Error(`Lease did not become ready within ${totalWaitSec}s`);
}
