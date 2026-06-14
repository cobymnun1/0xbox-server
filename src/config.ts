import "dotenv/config";

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}`);
  return val;
}

export const AKASH_MNEMONIC = requireEnv("AKASH_MNEMONIC");
export const AKASH_RPC = process.env.AKASH_RPC ?? "https://rpc.akashnet.net:443";
export const AKASH_GRPC = process.env.AKASH_GRPC ?? "https://akash-grpc.publicnode.com:443";

export const STREAMER_IMAGE = process.env.STREAMER_IMAGE ?? "cobymnun/0xbox-streamer:latest";
export const MAX_USD_PER_HOUR = Number(process.env.AKASH_MAX_USD_PER_HOUR ?? "2.80");
export const DEPOSIT_UACT = Number(process.env.AKASH_DEPOSIT_UACT ?? "2000000");
export const CONTROL_TOKEN = process.env.CONTROL_TOKEN ?? "";
export const PORT = Number(process.env.PORT ?? "3000");

// Connect API — automated container pairing orchestration
export const AUTO_HTML_BASE_URL =
  process.env.AUTO_HTML_BASE_URL ?? "http://localhost:3001";
export const CONNECT_PIN_TIMEOUT_MS = Number(
  process.env.CONNECT_PIN_TIMEOUT_MS ?? "120000",
);

// Sunshine Web UI / pairing credentials. The streamer image generates random
// creds when these are unset, which makes external pairing (POST /api/pin)
// impossible. Pin them to known values so the client can pair via curl -u.
export const SUNSHINE_USER = process.env.SUNSHINE_USER ?? "sunshine";
export const SUNSHINE_PASS = process.env.SUNSHINE_PASS ?? CONTROL_TOKEN;

export const BLOCKS_PER_HOUR = 600;
export const BID_POLL_INTERVAL_MS = 15_000;
export const BID_POLL_MAX_ATTEMPTS = 20;
export const LEASE_POLL_INTERVAL_MS = 10_000;
export const LEASE_POLL_MAX_ATTEMPTS = 60;

// --- Best-match provider finder ---
// Acceptance floor: a node must have a free gaming GPU plus at least this much
// available CPU and RAM to be considered. We then request exactly this floor for
// CPU/RAM (to maximize matches) and grab as much storage as the node has free.
export const MIN_CPU_CORES = Number(process.env.MIN_CPU_CORES ?? "8");
export const MIN_MEM_GI = Number(process.env.MIN_MEM_GI ?? "16");
export const REQUEST_CPU_UNITS = Number(process.env.REQUEST_CPU_UNITS ?? String(MIN_CPU_CORES));
export const REQUEST_MEM_GI = Number(process.env.REQUEST_MEM_GI ?? String(MIN_MEM_GI));

// Storage sizing: take as much of the node's free ephemeral storage as is safe.
export const STORAGE_SAFETY_FACTOR = Number(process.env.STORAGE_SAFETY_FACTOR ?? "0.85");
export const MIN_STORAGE_GI = Number(process.env.MIN_STORAGE_GI ?? "32");
export const MAX_STORAGE_GI = Number(process.env.MAX_STORAGE_GI ?? "2000");

// How many top-ranked candidates to deploy in parallel and race for bids.
export const MAX_PARALLEL_DEPLOYMENTS = Number(process.env.MAX_PARALLEL_DEPLOYMENTS ?? "5");

// Provider /status discovery tuning.
export const PROVIDER_STATUS_TIMEOUT_MS = Number(process.env.PROVIDER_STATUS_TIMEOUT_MS ?? "15000");
export const PROVIDER_STATUS_CONCURRENCY = Number(process.env.PROVIDER_STATUS_CONCURRENCY ?? "50");

export const GIB = 1024 ** 3;

export function computeMaxUactPerBlock(maxUsdPerHour: number): number {
  const uactPerHour = maxUsdPerHour * 1_000_000;
  return Math.max(1, Math.floor(uactPerHour / BLOCKS_PER_HOUR));
}
