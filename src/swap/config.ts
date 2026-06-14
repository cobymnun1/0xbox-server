import "dotenv/config";

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

// --- Wallets / endpoints (loaded lazily so unrelated commands don't require them) ---
export function getBaseMnemonic(): string {
  return requireEnv("BASE_MNEMONIC");
}

export function getNobleMnemonic(): string {
  return requireEnv("NOBLE_MNEMONIC");
}

export const BASE_RPC = process.env.BASE_RPC ?? "https://mainnet.base.org";
export const NOBLE_RPC = process.env.NOBLE_RPC ?? "https://noble-rpc.polkachu.com";
// REST/LCD gateway used for read-only x/swap queries (pools, simulate_swap).
export const NOBLE_LCD = (process.env.NOBLE_LCD ?? "https://noble-api.polkachu.com").replace(/\/$/, "");
export const CIRCLE_IRIS_API = (process.env.CIRCLE_IRIS_API ?? "https://iris-api.circle.com").replace(/\/$/, "");

// --- Swap defaults ---
export const SWAP_AMOUNT_USDC = process.env.SWAP_AMOUNT_USDC ?? "1.0";
export const SWAP_TARGET_DENOM = process.env.SWAP_TARGET_DENOM ?? "uusdc";
export const SWAP_SLIPPAGE_BPS = Number(process.env.SWAP_SLIPPAGE_BPS ?? "100");

// Noble enforces a minimum gas price (mainnet: 0.1uusdc / 0.1uusdn / ...). The Noble wallet must
// therefore hold a small balance of the fee denom to pay for the receive + swap transactions.
export const NOBLE_GAS_PRICE = process.env.NOBLE_GAS_PRICE ?? "0.1uusdc";

// --- CCTP domains ---
export const BASE_DOMAIN = 6;
export const NOBLE_DOMAIN = 4;

// --- Base mainnet CCTP V1 contracts (Noble only supports CCTP V1) ---
// USDC token on Base.
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as const;
// TokenMessenger V1 (entrypoint for depositForBurn / depositForBurnWithCaller).
export const BASE_TOKEN_MESSENGER = "0x1682Ae6375C4E4A97e4B583BC394c861A46D8962" as const;
// MessageTransmitter V1 (emits the MessageSent event we attest over).
export const BASE_MESSAGE_TRANSMITTER = "0xAD09780d193884d503182aD4588450C416D6F9D4" as const;

// --- Noble chain ---
export const NOBLE_CHAIN_PREFIX = "noble";
// USDC minted natively on Noble by the CCTP module.
export const NOBLE_USDC_DENOM = "uusdc";
// Noble Dollar; every x/swap pool is paired against USDN.
export const NOBLE_USDN_DENOM = "uusdn";

// --- Polling cadence ---
// CCTP V1 attestations only appear after Base hard finality (~13-19 min).
export const ATTESTATION_POLL_INTERVAL_MS = 15_000;
export const ATTESTATION_TIMEOUT_MS = 45 * 60 * 1000;
export const NOBLE_BALANCE_POLL_INTERVAL_MS = 5_000;
// Circle's relayer mints shortly after attestation; allow generous slack for relayer lag.
export const NOBLE_BALANCE_TIMEOUT_MS = 15 * 60 * 1000;

export const USDC_DECIMALS = 6;

// --- Base treasury (OxboxTreasury.sol) ---
export const OXBOX_TOKEN = (process.env.OXBOX_TOKEN ?? "0x247ca10cfa12ac792738cac6092ef9ef35009ba3") as `0x${string}`;
export const BASE_WETH = "0x4200000000000000000000000000000000000006" as const;
export const BASE_SWAP_ROUTER = "0x2626664c2603336E57B271c5C0b26F421741e481" as const;
export const BASE_QUOTER_V2 = "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a" as const;
export const BASE_V3_FACTORY = "0x33128a8fC17869897dcE68Ed026d694621f6FDfD" as const;
export const BASE_POOL_MANAGER = "0x498581ff718922c3f8e6a244956af099b2652b2b" as const;
export const BASE_V4_QUOTER = "0x0d5e0f971ed27fbff6c2837bf31316121532048d" as const;

/** Canonical Uniswap V4 OXBOX/WETH pool on Base (GAME liquidity). */
export const DEFAULT_OXBOX_V4_POOL = {
  fee: 8388608,
  tickSpacing: 200,
  hooks: "0xBDF938149ac6a781F94FAa0ed45E6A0e984c6544" as const,
  poolId: "0xdefb0ba58ce741178c9b18dd81cf7fca32a48a5cc84553359616229b5498d8a4" as const,
};

export const TREASURY_BRIDGE_THRESHOLD_USDC = process.env.TREASURY_BRIDGE_THRESHOLD_USDC ?? "10";
export const TREASURY_CONTRACT_ADDRESS = process.env.TREASURY_CONTRACT_ADDRESS ?? "";
export const TREASURY_SLIPPAGE_BPS = Number(process.env.TREASURY_SLIPPAGE_BPS ?? "100");
export const TREASURY_GAS_RESERVE_BPS = Number(process.env.TREASURY_GAS_RESERVE_BPS ?? "500"); // 5% kept on Noble for Skip gas

export const EXPECTED_NOBLE_RECIPIENT =
  process.env.NOBLE_MINT_RECIPIENT ?? "noble10kzyjj4afgtj788aava6zlsmykj5je8vpx4g50";
export const AKASH_RECIPIENT =
  process.env.AKASH_RECIPIENT ?? "akash157axqch9plfyt7pw7dxy8tz06y2weh93wvgkfp";

export const TREASURY_STATE_FILE = process.env.TREASURY_STATE_FILE ?? "treasury-state.json";
export const TREASURY_PIPELINE_STATE_FILE =
  process.env.TREASURY_PIPELINE_STATE_FILE ?? "treasury-pipeline-state.json";
export const TREASURY_WATCH_POLL_MS = Number(process.env.TREASURY_WATCH_POLL_MS ?? "15000");

/** Base wallet USDC balance polling (no contract events). */
export const BASE_WALLET_BRIDGE_THRESHOLD_USDC =
  process.env.BASE_WALLET_BRIDGE_THRESHOLD_USDC ?? "100";
export const BASE_WALLET_BRIDGE_BPS = Number(process.env.BASE_WALLET_BRIDGE_BPS ?? "8500");
export const BASE_WALLET_POLL_MS = Number(
  process.env.BASE_WALLET_POLL_MS ?? process.env.TREASURY_WATCH_POLL_MS ?? "60000",
);
/** Noble balance poll before routing to Akash (default 5 minutes). */
export const NOBLE_AKASH_POLL_MS = Number(process.env.NOBLE_AKASH_POLL_MS ?? "300000");
