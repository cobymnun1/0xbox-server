import type { ChainSDK } from "./sdk.js";
import { DEPOSIT_UACT } from "../config.js";

const DEPLOYMENT_ACTIVE = 1;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function getUniqueDseq(
  sdk: ChainSDK,
  usedDseqs: Set<number>,
  timeoutMs = 90_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  console.log("[dseq] Fetching unique deployment sequence number...");

  while (Date.now() < deadline) {
    const latestBlock = await sdk.cosmos.base.tendermint.v1beta1.getLatestBlock({});
    const dseq = Number(latestBlock.block!.header!.height);

    if (!usedDseqs.has(dseq)) {
      usedDseqs.add(dseq);
      console.log(`[dseq] Got dseq=${dseq}`);
      return dseq;
    }

    console.log(`[dseq] dseq=${dseq} already used, waiting for next block...`);
    await sleep(6_500);
  }

  throw new Error("Timed out waiting for unique dseq");
}

export async function createDeployment(
  sdk: ChainSDK,
  address: string,
  dseq: number,
  groupSpecs: any,
  hash: Uint8Array,
): Promise<void> {
  const depositAct = (DEPOSIT_UACT / 1_000_000).toFixed(2);
  console.log(`[deploy] Creating deployment dseq=${dseq} | deposit=${depositAct} ACT...`);

  try {
    await sdk.akash.deployment.v1beta4.createDeployment(
      {
        id: { owner: address, dseq },
        groups: groupSpecs,
        hash,
        deposit: {
          amount: { denom: "uact", amount: String(DEPOSIT_UACT) },
          sources: [1],
        },
        reclamation: undefined,
      },
      {
        fee: {
          amount: [{ denom: "uakt", amount: "25000" }],
          gas: "500000",
        },
      },
    );
    console.log(`[deploy] Deployment dseq=${dseq} created on-chain successfully.`);
  } catch (err: any) {
    console.error(`[deploy] ERROR creating deployment dseq=${dseq}: ${err.message}`);
    if (err.message?.includes("insufficient funds")) {
      console.error("[deploy] Wallet does not have enough funds. Check balances.");
    }
    throw err;
  }
}

export async function closeStaleDeployments(
  sdk: ChainSDK,
  address: string,
): Promise<number> {
  console.log("[cleanup] Checking for stale active deployments...");

  const res = await sdk.akash.deployment.v1beta4.getDeployments({
    filters: { owner: address },
  });

  const active = (res.deployments ?? []).filter(
    (e) => (e.deployment?.state ?? 0) === DEPLOYMENT_ACTIVE,
  );

  if (active.length === 0) {
    console.log("[cleanup] No stale deployments found.");
    return 0;
  }

  console.log(`[cleanup] Found ${active.length} stale deployment(s), closing...`);

  for (const entry of active) {
    const rawDseq = entry.deployment?.id?.dseq;
    const dseq = Number(
      typeof rawDseq === "object" && rawDseq !== null && "low" in rawDseq
        ? (rawDseq as any).low
        : rawDseq,
    );
    await closeDeployment(sdk, address, dseq);
  }

  console.log(`[cleanup] Closed ${active.length} stale deployment(s).`);
  return active.length;
}

export async function closeDeployment(
  sdk: ChainSDK,
  address: string,
  dseq: number,
): Promise<void> {
  try {
    console.log(`[close] Closing deployment dseq=${dseq}...`);
    await sdk.akash.deployment.v1beta4.closeDeployment({
      id: { owner: address, dseq },
    });
    console.log(`[close] Closed deployment dseq=${dseq}`);
  } catch (err: any) {
    console.warn(`[close] Failed to close dseq=${dseq}: ${err.message}`);
  }
}
