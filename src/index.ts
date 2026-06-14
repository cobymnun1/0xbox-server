import { promises as dns } from "node:dns";
import {
  MAX_PARALLEL_DEPLOYMENTS,
  REQUEST_CPU_UNITS,
  REQUEST_MEM_GI,
  GIB,
} from "./config.js";
import { initSdk, checkBalances } from "./akash/sdk.js";
import { ensureActBalance } from "./akash/funding.js";
import { buildSdl } from "./akash/sdl.js";
import { findGpuCandidates, storageGiForNode } from "./akash/providerFinder.js";
import {
  closeStaleDeployments,
  getUniqueDseq,
  createDeployment,
  closeDeployment,
} from "./akash/deploy.js";
import { raceBidsAcrossDeployments, type TrackedDeployment } from "./akash/bid.js";
import { createLease, sendManifest, waitForLeaseReady } from "./akash/lease.js";
import {
  trackDeployment,
  untrackDeployment,
  registerShutdownHandler,
  cleanupAll,
} from "./akash/cleanup.js";
import { startConnectServer } from "./connect/server.js";

async function resolveIngressHost(leaseHost: string): Promise<string> {
  if (process.env.INGRESS_HOST) return process.env.INGRESS_HOST;
  try {
    const { address } = await dns.lookup(leaseHost, { family: 4 });
    return address;
  } catch {
    return leaseHost;
  }
}

async function main() {
  console.log("╔══════════════════════════════════╗");
  console.log("║   0xbox Akash GPU Spawner        ║");
  console.log("╚══════════════════════════════════╝\n");

  // Step 1: Initialize SDK
  console.log("--- Step 1/8: Initialize SDK ---");
  const { sdk, address } = await initSdk();
  registerShutdownHandler(sdk, address);

  // Step 2: Check balances
  console.log("\n--- Step 2/8: Check wallet balances ---");
  await checkBalances(sdk, address);

  // Step 3: Close stale deployments
  console.log("\n--- Step 3/8: Close stale deployments ---");
  await closeStaleDeployments(sdk, address);

  // Step 4: Find best-match GPU providers by live availability
  console.log("\n--- Step 4/8: Find best-match GPU providers ---");
  const candidates = await findGpuCandidates(sdk);
  if (candidates.length === 0) {
    console.error("\n[FAIL] No provider has a free gaming-GPU node meeting the requirements right now.");
    process.exit(1);
  }
  const targets = candidates.slice(0, MAX_PARALLEL_DEPLOYMENTS);

  // Step 5: Ensure ACT funding for the deployments we are about to create
  console.log("\n--- Step 5/8: Ensure ACT funding ---");
  await ensureActBalance(sdk, address, targets.length);

  // Step 6: Create one targeted deployment per top candidate (greedy on storage)
  console.log("\n--- Step 6/8: Create deployments for best-match providers ---");
  console.log(`Racing ${targets.length} provider(s) (best GPU with a bid wins):\n`);

  const usedDseqs = new Set<number>();
  const deployments: TrackedDeployment[] = [];

  for (const c of targets) {
    const host = new URL(c.hostUri).hostname;
    const storageGi = storageGiForNode(c.availStorageBytes);
    const label = `${c.gpuModel}@${host}`;
    console.log(
      `[${label}] Building SDL (GPU ${c.gpuModel}, ${REQUEST_CPU_UNITS} CPU / ${REQUEST_MEM_GI}Gi RAM / ${storageGi}Gi storage; node has ${(c.availStorageBytes / GIB).toFixed(0)}Gi free)...`,
    );

    const { groups, groupSpecs, hash } = await buildSdl({
      gpuModel: c.gpuModel,
      cpuUnits: REQUEST_CPU_UNITS,
      memoryGi: REQUEST_MEM_GI,
      storageGi,
    });

    const dseq = await getUniqueDseq(sdk, usedDseqs);
    await createDeployment(sdk, address, dseq, groupSpecs, hash);
    trackDeployment(dseq);

    deployments.push({
      tierId: label,
      rank: c.rank,
      dseq,
      groups,
      groupSpecs,
    });
  }

  console.log(`\n${deployments.length} deployments created on-chain. Deployment summary:`);
  for (const d of deployments) {
    console.log(`  - ${d.tierId}: dseq=${d.dseq}`);
  }

  // Step 7: Race for bids
  console.log("\n--- Step 7/8: Wait for provider bids ---");
  const result = await raceBidsAcrossDeployments(sdk, address, deployments);

  if (!result) {
    console.error("\n[FAIL] No bids received. Cleaning up all deployments...");
    await cleanupAll();
    process.exit(1);
  }

  const { deployment: winnerDeploy, bid: winnerBidResponse } = result;

  // Close losing deployments
  const losers = deployments.filter((d) => d.dseq !== winnerDeploy.dseq);
  console.log(`\n[race] Closing ${losers.length} losing deployment(s)...`);
  for (const loser of losers) {
    loser.closed = true;
    untrackDeployment(loser.dseq);
    await closeDeployment(sdk, address, loser.dseq);
  }
  console.log("[race] Losing deployments closed.");

  // Step 8: Create lease and send manifest
  console.log("\n--- Step 8/8: Create lease and deploy container ---");
  const bidId = winnerBidResponse.bid!.id!;
  const providerHostUri = await createLease(sdk, bidId);

  await sendManifest(providerHostUri, winnerDeploy.dseq, winnerDeploy.groups);

  const gseq = Number(bidId.gseq ?? 1);
  const oseq = Number(bidId.oseq ?? 1);
  const leaseStatus = await waitForLeaseReady(
    providerHostUri,
    winnerDeploy.dseq,
    gseq,
    oseq,
  );

  console.log("\n╔══════════════════════════════════╗");
  console.log("║   DEPLOYMENT LIVE                ║");
  console.log("╚══════════════════════════════════╝");
  console.log(`  GPU:      ${winnerDeploy.tierId} (rank ${winnerDeploy.rank})`);
  console.log(`  DSEQ:     ${winnerDeploy.dseq}`);
  console.log(`  Provider: ${bidId.provider}`);
  console.log(`  URI:      ${providerHostUri}`);
  console.log(`  Services: ${JSON.stringify(leaseStatus.services)}`);
  console.log(`  Ports:    ${JSON.stringify(leaseStatus.forwardedPorts)}`);

  const portEntries = (leaseStatus.forwardedPorts as any).streamer ?? [];
  const leaseHost = portEntries[0]?.host ?? new URL(providerHostUri).hostname;
  const mappings: Record<string, number> = {};
  for (const entry of portEntries) {
    mappings[String(entry.port)] = entry.externalPort;
  }

  const ingressHost = await resolveIngressHost(leaseHost);

  console.log(`\n  Mappings: ${JSON.stringify(mappings)}`);
  console.log(`  Ingress host: ${ingressHost} (lease host: ${leaseHost})`);

  startConnectServer({ host: ingressHost, ports: mappings });
}

main().catch(async (err) => {
  console.error("\n[FATAL]", err.message || err);
  if (err.cause) {
    console.error("[FATAL] Cause:", err.cause.message || err.cause);
  }
  await cleanupAll();
  process.exit(1);
});
