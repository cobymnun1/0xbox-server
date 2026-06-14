import { formatUnits, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { cosmosAddressToBytes32 } from "./cosmos.js";
import { createBasePublicClient, createBaseWalletClient } from "./baseClient.js";
import {
  BASE_USDC,
  BASE_TOKEN_MESSENGER,
  NOBLE_DOMAIN,
  USDC_DECIMALS,
  getBaseMnemonic,
} from "./config.js";

const ERC20_ABI = [
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

const TOKEN_MESSENGER_ABI = [
  {
    type: "function",
    name: "depositForBurn",
    stateMutability: "nonpayable",
    inputs: [
      { name: "amount", type: "uint256" },
      { name: "destinationDomain", type: "uint32" },
      { name: "mintRecipient", type: "bytes32" },
      { name: "burnToken", type: "address" },
    ],
    outputs: [{ name: "_nonce", type: "uint64" }],
  },
] as const;

function createContext() {
  const account = mnemonicToAccount(getBaseMnemonic());
  const publicClient = createBasePublicClient();
  const walletClient = createBaseWalletClient(account);
  return { account, publicClient, walletClient };
}

let _ctx: ReturnType<typeof createContext> | null = null;

// Lazily construct viem clients so importing this module doesn't require BASE_MNEMONIC.
function ctx() {
  if (!_ctx) _ctx = createContext();
  return _ctx;
}

export function getBaseAddress(): Hex {
  return ctx().account.address;
}

// Re-export for callers that imported from base.ts
export { cosmosAddressToBytes32 } from "./cosmos.js";

export async function getUsdcBalance(): Promise<bigint> {
  const { publicClient, account } = ctx();
  return publicClient.readContract({
    address: BASE_USDC,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [account.address],
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function readAllowance(): Promise<bigint> {
  const { publicClient, account } = ctx();
  return publicClient.readContract({
    address: BASE_USDC,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [account.address, BASE_TOKEN_MESSENGER],
  });
}

// The public Base RPC load-balances across nodes, so a freshly confirmed approve may not be
// visible immediately. Poll until the allowance propagates before relying on it.
async function waitForAllowance(amount: bigint, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if ((await readAllowance()) >= amount) return;
    await sleep(3_000);
  }
  throw new Error("Timed out waiting for USDC allowance to propagate on the Base RPC");
}

/** Approves the TokenMessenger to spend `amount` USDC if the current allowance is insufficient. */
export async function ensureAllowance(amount: bigint): Promise<void> {
  const { walletClient, publicClient, account } = ctx();
  if ((await readAllowance()) >= amount) {
    console.log(`[base] USDC allowance already sufficient`);
    return;
  }

  console.log(`[base] Approving ${formatUnits(amount, USDC_DECIMALS)} USDC to TokenMessenger...`);
  const hash = await walletClient.writeContract({
    account,
    chain: base,
    address: BASE_USDC,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [BASE_TOKEN_MESSENGER, amount],
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`USDC approve reverted (tx ${hash})`);
  }
  console.log(`[base] Approve confirmed: ${hash}`);

  // Wait until the new allowance is observable before the burn estimates gas against it.
  await waitForAllowance(amount);
  console.log(`[base] Allowance propagated`);
}

export interface BurnResult {
  txHash: Hex;
}

/**
 * Burns USDC on Base via CCTP V1, destined for Noble. Uses a plain depositForBurn (no
 * destinationCaller) so Circle's relayer automatically mints the USDC on Noble. Retries on stale
 * "exceeds allowance" reverts caused by RPC read-after-write lag.
 */
export async function depositForBurnToNoble(params: {
  amount: bigint;
  nobleAddress: string;
}): Promise<BurnResult> {
  const { amount, nobleAddress } = params;
  const { publicClient, walletClient, account } = ctx();
  const mintRecipient = cosmosAddressToBytes32(nobleAddress);

  console.log(`[base] depositForBurn: ${formatUnits(amount, USDC_DECIMALS)} USDC -> Noble (${nobleAddress}) [Circle auto-relay]`);

  const maxAttempts = 4;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await waitForAllowance(amount, 30_000);
      const txHash = await walletClient.writeContract({
        account,
        chain: base,
        address: BASE_TOKEN_MESSENGER,
        abi: TOKEN_MESSENGER_ABI,
        functionName: "depositForBurn",
        args: [amount, NOBLE_DOMAIN, mintRecipient, BASE_USDC],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
      if (receipt.status !== "success") {
        throw new Error(`depositForBurn reverted (tx ${txHash})`);
      }
      console.log(`[base] Burn confirmed in block ${receipt.blockNumber}: ${txHash}`);
      return { txHash };
    } catch (err) {
      lastErr = err;
      const msg = (err as any)?.message ?? String(err);
      if (/allowance/i.test(msg) && attempt < maxAttempts) {
        console.warn(`[base] Burn attempt ${attempt} saw stale allowance; retrying in 5s...`);
        await sleep(5_000);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}
