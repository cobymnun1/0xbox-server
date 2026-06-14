import { createPublicClient, createWalletClient, http, type Account, type PublicClient, type WalletClient } from "viem";
import { base } from "viem/chains";

/** Public Base RPC endpoints; primary is BASE_RPC from env, then fallbacks when rate-limited. */
export function getBaseRpcUrls(): string[] {
  const primary = process.env.BASE_RPC ?? "https://mainnet.base.org";
  const fallbacks = [
    "https://base.llamarpc.com",
    "https://base-rpc.publicnode.com",
    "https://1rpc.io/base",
    "https://base.meowrpc.com",
    "https://base.drpc.org",
  ];
  return [...new Set([primary, ...fallbacks])];
}

export function createBasePublicClient(rpcUrl?: string): PublicClient {
  const url = rpcUrl ?? getBaseRpcUrls()[0];
  return createPublicClient({
    chain: base,
    transport: http(url, { timeout: 30_000 }),
  }) as PublicClient;
}

export function createBaseWalletClient(account: Account, rpcUrl?: string): WalletClient {
  const url = rpcUrl ?? getBaseRpcUrls()[0];
  return createWalletClient({
    account,
    chain: base,
    transport: http(url, { timeout: 30_000 }),
  }) as WalletClient;
}

export function isRetryableRpcError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  return (
    isRateLimitError(err) ||
    msg.includes("http request failed") ||
    msg.includes("fetch failed") ||
    msg.includes("econnreset") ||
    msg.includes("timeout") ||
    /\b5\d{2}\b/.test(msg)
  );
}

export function isRateLimitError(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err).toLowerCase();
  return msg.includes("rate limit") || msg.includes("too many requests") || msg.includes("429");
}

export async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

type BasePublicClient = PublicClient;

/** Retry RPC calls, rotating through fallback endpoints on rate limits. */
export async function withRpcRetry<T>(
  label: string,
  fn: (client: BasePublicClient) => Promise<T>,
  maxAttempts = 6,
): Promise<T> {
  const urls = getBaseRpcUrls();
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const rpcUrl = urls[(attempt - 1) % urls.length];
    const client = createBasePublicClient(rpcUrl);
    try {
      return await fn(client);
    } catch (err) {
      lastErr = err;
      if (isRetryableRpcError(err) && attempt < maxAttempts) {
        const waitMs = 1500 * attempt;
        console.warn(
          `[base-rpc] ${label}: RPC error on ${rpcUrl}; retry ${attempt}/${maxAttempts} in ${waitMs}ms...`,
        );
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
