import type { ChainSDK } from "./sdk.js";
import {
  BID_POLL_INTERVAL_MS,
  BID_POLL_MAX_ATTEMPTS,
  computeMaxUactPerBlock,
  MAX_USD_PER_HOUR,
} from "../config.js";

export interface TrackedDeployment {
  tierId: string;
  rank: number;
  dseq: number;
  groups: any;
  groupSpecs: any;
  closed?: boolean;
}

export interface BidWinner {
  deployment: TrackedDeployment;
  bid: any;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function raceBidsAcrossDeployments(
  sdk: ChainSDK,
  address: string,
  deployments: TrackedDeployment[],
): Promise<BidWinner | null> {
  const maxUactPerBlock = computeMaxUactPerBlock(MAX_USD_PER_HOUR);
  const totalWaitSec = (BID_POLL_INTERVAL_MS * BID_POLL_MAX_ATTEMPTS) / 1000;

  console.log(`[bids] Waiting for bids across ${deployments.length} GPU cards`);
  console.log(`[bids] Max price: ${maxUactPerBlock} uact/block (~$${MAX_USD_PER_HOUR}/hr)`);
  console.log(`[bids] Strategy: on first poll with any bids, pick highest-ranked GPU`);
  console.log(`[bids] GPU priority: ${[...deployments].sort((a, b) => a.rank - b.rank).map((d) => d.tierId).join(" > ")}`);
  console.log(`[bids] Polling every ${BID_POLL_INTERVAL_MS / 1000}s, up to ${BID_POLL_MAX_ATTEMPTS} attempts (~${totalWaitSec}s total)`);

  const INITIAL_DELAY_MS = 3_000;
  for (let attempt = 1; attempt <= BID_POLL_MAX_ATTEMPTS; attempt++) {
    await sleep(attempt === 1 ? INITIAL_DELAY_MS : BID_POLL_INTERVAL_MS);

    const elapsed = Math.round((INITIAL_DELAY_MS + (attempt - 1) * BID_POLL_INTERVAL_MS) / 1000);
    console.log(`[bids] Poll ${attempt}/${BID_POLL_MAX_ATTEMPTS} (${elapsed}s elapsed)...`);

    // Collect all affordable bids from this round
    const candidates: BidWinner[] = [];

    for (const deployment of deployments) {
      if (deployment.closed) continue;

      try {
        const res = await sdk.akash.market.v1beta5.getBids({
          filters: { owner: address, dseq: deployment.dseq, state: "open" },
        });

        const bids = res.bids ?? [];
        if (bids.length === 0) {
          console.log(`[bids]   ${deployment.tierId} (rank ${deployment.rank}): no bids`);
          continue;
        }

        const affordable = bids
          .filter((b) => Number(b.bid?.price?.amount ?? 0) <= maxUactPerBlock)
          .sort((a, b) => Number(a.bid?.price?.amount ?? 0) - Number(b.bid?.price?.amount ?? 0));

        if (affordable.length === 0) {
          const prices = bids.map((b) => Number(b.bid?.price?.amount ?? 0));
          console.log(`[bids]   ${deployment.tierId} (rank ${deployment.rank}): ${bids.length} bid(s) but all exceed max price (${prices.join(", ")})`);
          continue;
        }

        const pricePerBlock = Number(affordable[0].bid?.price?.amount ?? 0);
        const pricePerHour = (pricePerBlock * 600) / 1_000_000;
        console.log(`[bids]   ${deployment.tierId} (rank ${deployment.rank}): affordable bid @ ${pricePerBlock} uact/block (~$${pricePerHour.toFixed(4)}/hr)`);

        candidates.push({ deployment, bid: affordable[0] });
      } catch (err: any) {
        console.warn(`[bids]   Error polling ${deployment.tierId}: ${err.message}`);
      }
    }

    if (candidates.length > 0) {
      // Pick the highest-ranked card (lowest rank number)
      candidates.sort((a, b) => a.deployment.rank - b.deployment.rank);
      const winner = candidates[0];
      const pricePerBlock = Number(winner.bid.bid?.price?.amount ?? 0);
      const pricePerHour = (pricePerBlock * 600) / 1_000_000;

      console.log(`[bids] *** WINNER (best of ${candidates.length} card(s) with bids) ***`);
      console.log(`[bids]   GPU:      ${winner.deployment.tierId} (rank ${winner.deployment.rank})`);
      console.log(`[bids]   DSEQ:     ${winner.deployment.dseq}`);
      console.log(`[bids]   Provider: ${winner.bid.bid?.id?.provider}`);
      console.log(`[bids]   Price:    ${pricePerBlock} uact/block (~$${pricePerHour.toFixed(4)}/hr)`);

      return winner;
    }
  }

  console.error(`[bids] No affordable bids received after ${totalWaitSec}s. Giving up.`);
  return null;
}
