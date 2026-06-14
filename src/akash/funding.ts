import type { ChainSDK } from "./sdk.js";
import { DEPOSIT_UACT } from "../config.js";

const DEFAULT_BME_MIN_MINT_UACT = 10_000_000; // $10 ACT minimum per mint
const GAS_RESERVE_UAKT = 500_000; // 0.5 AKT reserved for gas
const ACT_MINT_TIMEOUT_MS = 30 * 60 * 1000; // 30 min
const ACT_MINT_POLL_INTERVAL_MS = 10_000; // 10s

const LEDGER_PENDING = 1;
const LEDGER_EXECUTED = 2;
const LEDGER_CANCELED = 3;

const BME_CANCEL_REASONS: Record<number, string> = {
  0: "unknown",
  1: "epsilon (output too small)",
  2: "zero oracle price",
  3: "insufficient funds",
  4: "invalid denom",
  5: "invalid amount",
  6: "minimum mint (output below chain minimum ACT)",
  7: "mint failed",
  8: "burn failed",
  9: "max attempts exceeded",
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function getBalance(sdk: ChainSDK, address: string, denom: string): Promise<number> {
  const res = await sdk.cosmos.bank.v1beta1.getBalance({ address, denom });
  return Number(res.balance?.amount ?? 0);
}

async function fetchAktUsdPrice(): Promise<number> {
  const override = process.env.AKASH_AKT_USD_PRICE;
  if (override) {
    const price = Number(override);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error("AKASH_AKT_USD_PRICE must be a positive number");
    }
    console.log(`[funding] Using AKT price override: $${price}`);
    return price;
  }

  console.log("[funding] Fetching AKT/USD price from CoinGecko...");
  const res = await fetch(
    "https://api.coingecko.com/api/v3/simple/price?ids=akash-network&vs_currencies=usd",
  );
  if (!res.ok) {
    throw new Error(`CoinGecko price fetch failed: HTTP ${res.status}`);
  }

  const data = (await res.json()) as any;
  const price = data?.["akash-network"]?.usd;
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("CoinGecko returned invalid AKT price");
  }

  console.log(`[funding] AKT price: $${price}`);
  return price;
}

function uaktNeededForUact(requiredUact: number, aktUsdPrice: number): number {
  const actNeeded = requiredUact / 1_000_000;
  return Math.max(1, Math.ceil((actNeeded / aktUsdPrice) * 1_000_000));
}

async function getMinMintUact(sdk: ChainSDK): Promise<number> {
  try {
    const params = await sdk.akash.bme.v1.getParams({});
    const minMint: any[] = (params as any).params?.minMint ?? (params as any).params?.min_mint ?? [];
    const entry = minMint.find((coin: any) => coin.denom === "uact");
    return Number(entry?.amount ?? DEFAULT_BME_MIN_MINT_UACT);
  } catch {
    console.warn("[funding] Could not query BME params, using default min mint ($10 ACT)");
    return DEFAULT_BME_MIN_MINT_UACT;
  }
}

function ledgerRecordKey(id: any): string {
  if (!id) return "";
  return `${id.owner ?? ""}/${id.fromDenom ?? id.from_denom ?? ""}/${id.toDenom ?? id.to_denom ?? ""}/${id.epoch ?? ""}`;
}

async function getWalletLedgerRecords(sdk: ChainSDK, address: string, status?: string): Promise<any[]> {
  const filters: any = { source: address };
  if (status) filters.status = status;

  const ledger = await sdk.akash.bme.v1.getLedgerRecords({
    filters,
    pagination: { limit: 20 },
  });

  return ((ledger as any).records ?? []).filter((record: any) => {
    const toDenom = record.id?.toDenom ?? record.id?.to_denom;
    return toDenom === "uact";
  });
}

async function findPendingMint(sdk: ChainSDK, address: string): Promise<any | null> {
  const records = await getWalletLedgerRecords(sdk, address, "ledger_record_status_pending");
  return records[0] ?? null;
}

async function findRecordByKey(sdk: ChainSDK, address: string, key: string): Promise<any | null> {
  const all = await getWalletLedgerRecords(sdk, address);
  return all.find((r: any) => ledgerRecordKey(r.id) === key) ?? null;
}

export async function ensureActBalance(sdk: ChainSDK, address: string, deploymentCount: number): Promise<void> {
  const requiredUact = DEPOSIT_UACT * deploymentCount;
  const requiredAct = (requiredUact / 1_000_000).toFixed(2);

  console.log(`[funding] Need ${requiredAct} ACT (${requiredUact} uact) for ${deploymentCount} deployments`);

  const currentUact = await getBalance(sdk, address, "uact");
  const currentAct = (currentUact / 1_000_000).toFixed(6);

  if (currentUact >= requiredUact) {
    console.log(`[funding] ACT balance sufficient: ${currentAct} ACT (need ${requiredAct})`);
    return;
  }

  const shortfall = requiredUact - currentUact;
  throw new Error(
    `Insufficient ACT balance: have ${currentAct} ACT, need ${requiredAct} ACT (shortfall: ${(shortfall / 1_000_000).toFixed(2)} ACT).`,
  );
}
