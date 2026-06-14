import type { ChainSDK } from "./sdk.js";
import {
  GIB,
  MIN_CPU_CORES,
  MIN_MEM_GI,
  MAX_PARALLEL_DEPLOYMENTS,
  PROVIDER_STATUS_TIMEOUT_MS,
  PROVIDER_STATUS_CONCURRENCY,
  STORAGE_SAFETY_FACTOR,
  MIN_STORAGE_GI,
  MAX_STORAGE_GI,
} from "../config.js";

/**
 * GPU hierarchy (best first). Models not listed are still accepted as gaming
 * GPUs (see isGamingGpu) but ranked below everything known.
 */
const GPU_HIERARCHY = [
  "rtx5090", "rtx5090m", "rtx5080",
  "rtx4090", "rtx4090m", "rtx4080s", "rtx4080super", "rtx4080",
  "rtx5070ti", "rtx4070tisuper", "rtx4070ti", "rtx5070", "rtx4070super", "rtx4070s", "rtx4070m", "rtx4070",
  "rtx5060ti", "rtx4060ti", "rtx5060", "rtx4060",
  "rtx3090ti", "rtx3090",
  "rtx3080ti", "rtx3080", "rtx3070ti", "rtx3070", "rtx3060ti", "rtx3060",
  "rtx2080ti", "rtx2080super", "rtx2080", "rtx2070super", "rtx2070", "rtx2060super", "rtx2060",
  "gtx1080ti", "gtx1080", "gtx1070ti", "gtx1070", "gtx1660ti", "gtx1660super", "gtx1660",
];

const GPU_RANK: Record<string, number> = Object.fromEntries(
  GPU_HIERARCHY.map((m, i) => [m, i + 1]),
);

const UNRANKED_GAMING_GPU = 500; // accepted gaming GPU but unknown tier

/** A consumer/gaming GPU: NVIDIA RTX/GTX with a numeric series (excludes A-series, datacenter cards). */
export function isGamingGpu(model: string): boolean {
  return /^(rtx|gtx)\d{3,4}/i.test(model);
}

export function gpuRank(model: string): number {
  return GPU_RANK[model.toLowerCase()] ?? UNRANKED_GAMING_GPU;
}

export interface GpuCandidate {
  owner: string; // provider on-chain address
  hostUri: string; // https://...:8443
  gpuModel: string; // best gaming model advertised by provider
  rank: number; // lower = better
  nodeName: string;
  availCpuMillis: number;
  availMemBytes: number;
  availGpu: number;
  availStorageBytes: number;
}

function gamingModelsFromAttributes(attrs: { key: string; value: string }[]): string[] {
  const models = new Set<string>();
  for (const a of attrs) {
    const m = a.key.match(/^capabilities\/gpu\/vendor\/[^/]+\/model\/([^/]+)$/);
    if (m && a.value === "true" && isGamingGpu(m[1])) {
      models.add(m[1].toLowerCase());
    }
  }
  return [...models];
}

async function fetchProviderStatus(hostUri: string, timeoutMs: number): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${hostUri.replace(/\/$/, "")}/status`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function mapConcurrent<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await fn(current);
    }
  });
  await Promise.all(workers);
}

/** Storage (in Gi) to request for a node: as much of its free ephemeral storage as is safe. */
export function storageGiForNode(availStorageBytes: number): number {
  const usableGi = Math.floor((availStorageBytes * STORAGE_SAFETY_FACTOR) / GIB);
  return Math.max(MIN_STORAGE_GI, Math.min(usableGi, MAX_STORAGE_GI));
}

/**
 * Discover providers with a node that has a free gaming GPU, >= MIN_CPU_CORES
 * cores free and >= MIN_MEM_GI RAM free. Ranked by GPU hierarchy, then by the
 * amount of free storage (so we can grab as much as possible).
 */
export async function findGpuCandidates(sdk: ChainSDK): Promise<GpuCandidate[]> {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0") {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  }

  const minCpuMillis = MIN_CPU_CORES * 1000;
  const minMemBytes = MIN_MEM_GI * GIB;

  console.log("[finder] Fetching on-chain provider registry...");
  const res = await sdk.akash.provider.v1beta4.getProviders({
    pagination: { limit: 5000 } as any,
  });
  const providers: any[] = (res as any).providers ?? [];

  const gpuProviders = providers
    .map((p) => ({
      owner: p.owner as string,
      hostUri: (p.hostUri ?? p.host_uri ?? "") as string,
      models: gamingModelsFromAttributes(p.attributes ?? []),
    }))
    .filter((p) => p.hostUri && p.models.length > 0);

  console.log(
    `[finder] ${providers.length} providers on-chain; ${gpuProviders.length} advertise a gaming GPU. Querying live inventory...`,
  );

  const candidates: GpuCandidate[] = [];
  let reachable = 0;

  await mapConcurrent(gpuProviders, PROVIDER_STATUS_CONCURRENCY, async (p) => {
    const status = await fetchProviderStatus(p.hostUri, PROVIDER_STATUS_TIMEOUT_MS);
    if (!status) return;
    reachable++;

    const nodes: any[] = status?.cluster?.inventory?.available?.nodes ?? [];
    const bestModel = [...p.models].sort((a, b) => gpuRank(a) - gpuRank(b))[0];

    for (const n of nodes) {
      const av = n.available ?? {};
      const availGpu = Number(av.gpu ?? 0);
      const availCpu = Number(av.cpu ?? 0);
      const availMem = Number(av.memory ?? 0);
      const availStorage = Number(av.storage_ephemeral ?? av.storageEphemeral ?? 0);

      if (availGpu >= 1 && availCpu >= minCpuMillis && availMem >= minMemBytes) {
        candidates.push({
          owner: p.owner,
          hostUri: p.hostUri,
          gpuModel: bestModel,
          rank: gpuRank(bestModel),
          nodeName: n.name ?? "?",
          availCpuMillis: availCpu,
          availMemBytes: availMem,
          availGpu,
          availStorageBytes: availStorage,
        });
      }
    }
  });

  // Keep the single best node per provider host (we deploy one order per host,
  // and a host may be registered under more than one owner address).
  const bestByHost = new Map<string, GpuCandidate>();
  for (const c of candidates) {
    const key = new URL(c.hostUri).hostname;
    const existing = bestByHost.get(key);
    if (!existing || c.rank < existing.rank || (c.rank === existing.rank && c.availStorageBytes > existing.availStorageBytes)) {
      bestByHost.set(key, c);
    }
  }

  const ranked = [...bestByHost.values()].sort(
    (a, b) => a.rank - b.rank || b.availStorageBytes - a.availStorageBytes,
  );

  console.log(
    `[finder] ${reachable}/${gpuProviders.length} GPU providers responded; ${ranked.length} have a free gaming GPU node meeting the floor (>=${MIN_CPU_CORES} cores, >=${MIN_MEM_GI}Gi RAM).`,
  );
  for (const c of ranked.slice(0, MAX_PARALLEL_DEPLOYMENTS)) {
    console.log(
      `[finder]   ${c.gpuModel} @ ${new URL(c.hostUri).hostname} (node ${c.nodeName}): ` +
      `${(c.availCpuMillis / 1000).toFixed(0)} cores, ${(c.availMemBytes / GIB).toFixed(0)}Gi RAM, ` +
      `${(c.availStorageBytes / GIB).toFixed(0)}Gi storage free -> request ${storageGiForNode(c.availStorageBytes)}Gi`,
    );
  }

  return ranked;
}
