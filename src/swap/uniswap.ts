import { type Hex, encodePacked, keccak256, toBytes, parseUnits } from "viem";
import {
  BASE_V3_FACTORY,
  BASE_POOL_MANAGER,
  OXBOX_TOKEN,
  BASE_USDC,
  BASE_WETH,
  BASE_QUOTER_V2,
  BASE_V4_QUOTER,
  DEFAULT_OXBOX_V4_POOL,
} from "./config.js";
import { withRpcRetry, sleep } from "./baseClient.js";

const FACTORY_ABI = [
  {
    type: "function",
    name: "getPool",
    stateMutability: "view",
    inputs: [
      { name: "tokenA", type: "address" },
      { name: "tokenB", type: "address" },
      { name: "fee", type: "uint24" },
    ],
    outputs: [{ name: "pool", type: "address" }],
  },
] as const;

const UNISWAP_V3_FEES = [100, 500, 3000, 10000] as const;

const V4_QUOTER_ABI = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          {
            name: "poolKey",
            type: "tuple",
            components: [
              { name: "currency0", type: "address" },
              { name: "currency1", type: "address" },
              { name: "fee", type: "uint24" },
              { name: "tickSpacing", type: "int24" },
              { name: "hooks", type: "address" },
            ],
          },
          { name: "zeroForOne", type: "bool" },
          { name: "exactAmount", type: "uint128" },
          { name: "hookData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

const V4_INIT_ABI = [
  {
    type: "event",
    name: "Initialize",
    inputs: [
      { name: "id", type: "bytes32", indexed: true },
      { name: "currency0", type: "address", indexed: true },
      { name: "currency1", type: "address", indexed: true },
      { name: "fee", type: "uint24", indexed: false },
      { name: "tickSpacing", type: "int24", indexed: false },
      { name: "hooks", type: "address", indexed: false },
      { name: "sqrtPriceX96", type: "uint160", indexed: false },
      { name: "tick", type: "int24", indexed: false },
    ],
  },
] as const;

export type OxboxV4PoolConfig = {
  fee: number;
  tickSpacing: number;
  hooks: Hex;
  poolId: Hex;
};

function sortTokens(a: Hex, b: Hex): [Hex, Hex] {
  return a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a];
}

/** Optional env overrides to skip on-chain pool discovery. */
export function getTreasurySwapFeesFromEnv(): {
  wethUsdcFee: number;
  oxboxV4: OxboxV4PoolConfig;
} | null {
  const wethUsdcFee = process.env.TREASURY_WETH_USDC_FEE;
  const oxboxV4Fee = process.env.TREASURY_OXBOX_V4_FEE;
  if (!wethUsdcFee || !oxboxV4Fee) return null;
  return {
    wethUsdcFee: Number(wethUsdcFee),
    oxboxV4: {
      fee: Number(oxboxV4Fee),
      tickSpacing: Number(process.env.TREASURY_OXBOX_V4_TICK_SPACING ?? "200"),
      hooks: (process.env.TREASURY_OXBOX_V4_HOOKS ??
        "0xBDF938149ac6a781F94FAa0ed45E6A0e984c6544") as Hex,
      poolId: (process.env.TREASURY_OXBOX_V4_POOL_ID ??
        "0xdefb0ba58ce741178c9b18dd81cf7fca32a48a5cc84553359616229b5498d8a4") as Hex,
    },
  };
}

const POOL_LIQUIDITY_ABI = [
  {
    type: "function",
    name: "liquidity",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint128" }],
  },
] as const;

/** Pick the V3 fee tier with the most liquidity for tokenA/tokenB. */
export async function findV3PoolFee(tokenA: Hex, tokenB: Hex): Promise<{ fee: number; pool: Hex } | null> {
  const [token0, token1] = sortTokens(tokenA, tokenB);

  let best: { fee: number; pool: Hex; liquidity: bigint } | null = null;

  for (const fee of UNISWAP_V3_FEES) {
    const pool = await withRpcRetry(`getPool fee=${fee}`, async (client) =>
      client.readContract({
        address: BASE_V3_FACTORY,
        abi: FACTORY_ABI,
        functionName: "getPool",
        args: [token0, token1, fee],
      }),
    );
    if (!pool || pool === "0x0000000000000000000000000000000000000000") {
      await sleep(100);
      continue;
    }

    const liquidity = await withRpcRetry(`pool liquidity fee=${fee}`, async (client) =>
      client.readContract({
        address: pool as Hex,
        abi: POOL_LIQUIDITY_ABI,
        functionName: "liquidity",
      }),
    );

    if (!best || liquidity > best.liquidity) {
      best = { fee, pool: pool as Hex, liquidity };
    }
    await sleep(100);
  }

  return best ? { fee: best.fee, pool: best.pool } : null;
}

/** Discover OXBOX/WETH Uniswap V4 pool via recent Initialize events, then verified defaults. */
export async function discoverOxboxV4Pool(): Promise<OxboxV4PoolConfig | null> {
  const fromEnv = getTreasurySwapFeesFromEnv();
  if (fromEnv) return fromEnv.oxboxV4;

  const latest = await withRpcRetry("getBlockNumber", (c) => c.getBlockNumber());
  const chunk = 40_000n;
  const maxLookback = 500_000n;

  for (let end = latest; end > latest - maxLookback; end -= chunk) {
    const from = end - chunk + 1n;
    try {
      const logs = await withRpcRetry(`v4 Initialize ${from}-${end}`, (client) =>
        client.getLogs({
          address: BASE_POOL_MANAGER,
          fromBlock: from,
          toBlock: end,
          event: V4_INIT_ABI[0],
          args: { currency0: OXBOX_TOKEN },
        }),
      );
      for (const log of logs) {
        const args = log.args as {
          id: Hex;
          fee: number;
          tickSpacing: number;
          hooks: Hex;
          currency1: Hex;
        };
        if (args.currency1.toLowerCase() === BASE_WETH.toLowerCase()) {
          return {
            fee: Number(args.fee),
            tickSpacing: Number(args.tickSpacing),
            hooks: args.hooks,
            poolId: args.id,
          };
        }
      }
    } catch {
      // skip chunk on RPC limits
    }
  }

  const fallback = defaultOxboxV4Pool();
  if (await verifyOxboxV4Pool(fallback)) {
    console.log("[uniswap] Using verified default OXBOX/WETH V4 pool (log scan skipped or empty)");
    return fallback;
  }
  return null;
}

export async function discoverOxboxSwapFees(): Promise<{
  wethUsdcFee: number;
  oxboxV4: OxboxV4PoolConfig;
}> {
  const fromEnv = getTreasurySwapFeesFromEnv();
  if (fromEnv) {
    console.log("[uniswap] Using fee tiers from env (skipping pool discovery)");
    return fromEnv;
  }

  const wethUsdc = await findV3PoolFee(BASE_WETH, BASE_USDC);
  if (!wethUsdc) throw new Error("No Uniswap V3 WETH/USDC pool on Base");

  const oxboxV4 = await discoverOxboxV4Pool();
  if (!oxboxV4) throw new Error("No Uniswap V4 OXBOX/WETH pool on Base");

  return {
    wethUsdcFee: wethUsdc.fee,
    oxboxV4,
  };
}

function defaultOxboxV4Pool(): OxboxV4PoolConfig {
  return {
    fee: DEFAULT_OXBOX_V4_POOL.fee,
    tickSpacing: DEFAULT_OXBOX_V4_POOL.tickSpacing,
    hooks: DEFAULT_OXBOX_V4_POOL.hooks,
    poolId: DEFAULT_OXBOX_V4_POOL.poolId,
  };
}

async function verifyOxboxV4Pool(config: OxboxV4PoolConfig): Promise<boolean> {
  try {
    const quote = await quoteOxboxToWethV4(parseUnits("1000", 18), config);
    return quote > 0n;
  } catch {
    return false;
  }
}

const QUOTER_ABI = [
  {
    type: "function",
    name: "quoteExactInputSingle",
    stateMutability: "nonpayable",
    inputs: [
      { name: "tokenIn", type: "address" },
      { name: "tokenOut", type: "address" },
      { name: "amountIn", type: "uint256" },
      { name: "fee", type: "uint24" },
      { name: "sqrtPriceLimitX96", type: "uint160" },
    ],
    outputs: [
      { name: "amountOut", type: "uint256" },
      { name: "sqrtPriceX96After", type: "uint160" },
      { name: "initializedTicksCrossed", type: "uint32" },
      { name: "gasEstimate", type: "uint256" },
    ],
  },
] as const;

export async function quoteExactInputSingle(
  tokenIn: Hex,
  tokenOut: Hex,
  amountIn: bigint,
  fee: number,
): Promise<bigint> {
  const result = await withRpcRetry("quoteExactInputSingle", async (client) =>
    client.simulateContract({
      address: BASE_QUOTER_V2,
      abi: QUOTER_ABI,
      functionName: "quoteExactInputSingle",
      args: [tokenIn, tokenOut, amountIn, fee, 0n],
    }),
  );
  return result.result[0];
}

export async function quoteOxboxToWethV4(amountIn: bigint, oxboxV4: OxboxV4PoolConfig): Promise<bigint> {
  const result = await withRpcRetry("v4 quoteExactInputSingle", async (client) =>
    client.simulateContract({
      address: BASE_V4_QUOTER,
      abi: V4_QUOTER_ABI,
      functionName: "quoteExactInputSingle",
      args: [
        {
          poolKey: {
            currency0: OXBOX_TOKEN,
            currency1: BASE_WETH,
            fee: oxboxV4.fee,
            tickSpacing: oxboxV4.tickSpacing,
            hooks: oxboxV4.hooks,
          },
          zeroForOne: true,
          exactAmount: amountIn,
          hookData: "0x",
        },
      ],
    }),
  );
  return result.result[0];
}

export function encodeV3Path(tokenA: Hex, fee: number, tokenB: Hex, fee2?: number, tokenC?: Hex): Hex {
  if (fee2 !== undefined && tokenC !== undefined) {
    return encodePacked(
      ["address", "uint24", "address", "uint24", "address"],
      [tokenA, fee, tokenB, fee2, tokenC],
    );
  }
  return encodePacked(["address", "uint24", "address"], [tokenA, fee, tokenB]);
}

export const BRIDGED_TO_NOBLE_TOPIC = keccak256(toBytes("BridgedToNoble(uint256,bytes32)"));
