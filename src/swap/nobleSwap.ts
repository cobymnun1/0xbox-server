import { getNobleClient } from "./noble.js";
import { MSG_SWAP_TYPE_URL, type MsgSwap, type Route } from "./proto.js";
import { NOBLE_LCD, NOBLE_USDC_DENOM, NOBLE_USDN_DENOM } from "./config.js";

interface Pool {
  id: string;
  address: string;
  algorithm: string;
  pair: string;
}

interface SimulateResponse {
  result: { denom: string; amount: string };
  swaps: Array<{
    pool_id: string;
    in: { denom: string; amount: string };
    out: { denom: string; amount: string };
    fees: Array<{ denom: string; amount: string }>;
  }>;
}

async function fetchPools(): Promise<Pool[]> {
  const res = await fetch(`${NOBLE_LCD}/noble/swap/v1/pools`);
  if (!res.ok) throw new Error(`Failed to fetch Noble pools: HTTP ${res.status}`);
  const data = (await res.json()) as { pools?: Pool[] };
  return data.pools ?? [];
}

/** Finds the pool whose non-USDN side equals `denom` (every Noble pool is paired against USDN). */
function findPoolByPair(pools: Pool[], denom: string): Pool {
  const pool = pools.find((p) => p.pair === denom);
  if (!pool) {
    throw new Error(`No Noble swap pool found for ${denom} (pools are paired against USDN)`);
  }
  return pool;
}

/**
 * Builds the swap route from uusdc to `targetDenom`. Since all pools pair against USDN, a target of
 * USDN is a single hop; any other token routes uusdc -> uusdn -> target (two hops).
 */
async function buildRoute(targetDenom: string): Promise<Route[]> {
  const pools = await fetchPools();
  const usdcPool = findPoolByPair(pools, NOBLE_USDC_DENOM);

  if (targetDenom === NOBLE_USDN_DENOM) {
    return [{ poolId: BigInt(usdcPool.id), denomTo: NOBLE_USDN_DENOM }];
  }

  const targetPool = findPoolByPair(pools, targetDenom);
  return [
    { poolId: BigInt(usdcPool.id), denomTo: NOBLE_USDN_DENOM },
    { poolId: BigInt(targetPool.id), denomTo: targetDenom },
  ];
}

function routesToJson(routes: Route[]): Array<{ pool_id: string; denom_to: string }> {
  return routes.map((r) => ({ pool_id: r.poolId.toString(), denom_to: r.denomTo }));
}

/** Simulates the swap via the LCD gateway and returns the expected output amount (base units). */
async function simulateSwap(amountIn: bigint, routes: Route[], targetDenom: string): Promise<bigint> {
  const body = {
    amount: { denom: NOBLE_USDC_DENOM, amount: amountIn.toString() },
    routes: routesToJson(routes),
    min: { denom: targetDenom, amount: "0" },
  };
  const res = await fetch(`${NOBLE_LCD}/noble/swap/v1/simulate_swap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`simulate_swap failed: HTTP ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as SimulateResponse;
  return BigInt(data.result.amount);
}

export interface SwapResult {
  txHash: string;
  amountIn: bigint;
  expectedOut: bigint;
  minOut: bigint;
  targetDenom: string;
}

/**
 * Swaps `amountIn` uusdc into `targetDenom` on Noble's x/swap module. Output is estimated via the
 * LCD simulate endpoint; `minOut` applies the given slippage tolerance.
 */
export async function swapUsdc(params: {
  amountIn: bigint;
  targetDenom: string;
  slippageBps: number;
}): Promise<SwapResult> {
  const { amountIn, targetDenom, slippageBps } = params;
  const { client, address } = await getNobleClient();

  const routes = await buildRoute(targetDenom);
  const hops = routes.map((r) => r.denomTo).join(" -> ");
  console.log(`[swap] Route: uusdc -> ${hops} (pools ${routes.map((r) => r.poolId).join(",")})`);

  const expectedOut = await simulateSwap(amountIn, routes, targetDenom);
  const minOut = (expectedOut * BigInt(10_000 - slippageBps)) / 10_000n;
  console.log(`[swap] Expected out: ${expectedOut} ${targetDenom} | min (slippage ${slippageBps}bps): ${minOut}`);

  const value: MsgSwap = {
    signer: address,
    amount: { denom: NOBLE_USDC_DENOM, amount: amountIn.toString() },
    routes,
    min: { denom: targetDenom, amount: minOut.toString() },
  };

  console.log("[swap] Broadcasting MsgSwap...");
  const result = await client.signAndBroadcast(address, [{ typeUrl: MSG_SWAP_TYPE_URL, value }], "auto");
  if (result.code !== 0) {
    throw new Error(`MsgSwap failed (code ${result.code}): ${result.rawLog}`);
  }
  console.log(`[swap] Swap complete: ${result.transactionHash}`);

  return { txHash: result.transactionHash, amountIn, expectedOut, minOut, targetDenom };
}
