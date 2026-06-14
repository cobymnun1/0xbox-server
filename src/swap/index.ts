import { parseUnits, formatUnits } from "viem";
import { USDC_DECIMALS, NOBLE_USDC_DENOM } from "./config.js";
import { getBaseAddress, getUsdcBalance, ensureAllowance, depositForBurnToNoble } from "./base.js";
import { fetchAttestation } from "./attestation.js";
import { getNobleClient, getBalance, waitForBalance } from "./noble.js";
import { swapUsdc, type SwapResult } from "./nobleSwap.js";
import { transferToAkash, type IbcTransferResult } from "./ibcTransfer.js";
import { swapUsdcToAkt, type SkipSwapResult } from "./skipSwap.js";

export interface BaseToNobleParams {
  /** Human-readable USDC amount, e.g. "1.5". */
  amountUsdc: string;
  /** Destination denom on Noble (default uusdc, i.e. keep USDC and skip the swap). */
  targetDenom?: string;
  /** Slippage tolerance in basis points (default 100 = 1%). */
  slippageBps?: number;
}

export interface BaseToNobleResult {
  burnTxHash: string;
  nobleAddress: string;
  swap?: SwapResult;
}

/**
 * Full Base USDC -> Noble flow:
 *  1. Burn USDC on Base (CCTP V1 depositForBurn).
 *  2. Wait for Circle's attestation.
 *  3. Circle's relayer auto-mints uusdc on Noble (we poll the balance until it lands).
 *  4. Swap uusdc -> targetDenom on Noble's x/swap (skipped when target is uusdc).
 */
export async function baseToNobleSwap(params: BaseToNobleParams): Promise<BaseToNobleResult> {
  const targetDenom = params.targetDenom ?? "uusdc";
  const slippageBps = params.slippageBps ?? 100;
  const amount = parseUnits(params.amountUsdc, USDC_DECIMALS);
  if (amount <= 0n) throw new Error("amountUsdc must be greater than 0");

  const { address: nobleAddress } = await getNobleClient();

  console.log("==================================================");
  console.log("  Base USDC -> Noble CCTP swap");
  console.log(`  Amount:   ${params.amountUsdc} USDC (${amount} uusdc)`);
  console.log(`  Base:     ${getBaseAddress()}`);
  console.log(`  Noble:    ${nobleAddress}`);
  console.log(`  Target:   ${targetDenom}`);
  console.log("==================================================\n");

  // Step 1: preflight Base USDC balance
  console.log("--- Step 1/5: Check Base USDC balance ---");
  const baseBalance = await getUsdcBalance();
  console.log(`[base] USDC balance: ${formatUnits(baseBalance, USDC_DECIMALS)}`);
  if (baseBalance < amount) {
    throw new Error(
      `Insufficient Base USDC: have ${formatUnits(baseBalance, USDC_DECIMALS)}, need ${params.amountUsdc}`,
    );
  }

  // Step 2: approve + burn on Base
  console.log("\n--- Step 2/5: Burn USDC on Base (CCTP) ---");
  const usdcBefore = await getBalance(NOBLE_USDC_DENOM);
  await ensureAllowance(amount);
  const { txHash: burnTxHash } = await depositForBurnToNoble({ amount, nobleAddress });

  // Step 3: wait for Circle attestation
  console.log("\n--- Step 3/5: Wait for Circle attestation ---");
  await fetchAttestation(burnTxHash);

  // Step 4: Circle's relayer auto-mints on Noble
  console.log("\n--- Step 4/5: Wait for auto-mint on Noble ---");
  console.log("[noble] Attestation ready; waiting for Circle's relayer to mint uusdc...");
  const usdcAfter = await waitForBalance(NOBLE_USDC_DENOM, usdcBefore + amount);
  console.log(`[noble] uusdc balance: ${formatUnits(usdcAfter, USDC_DECIMALS)} (+${params.amountUsdc})`);

  // Step 5: swap on Noble
  if (targetDenom === NOBLE_USDC_DENOM) {
    console.log("\n--- Step 5/5: Swap skipped (target is uusdc) ---");
    console.log("\n==================================================");
    console.log("  DONE");
    console.log(`  Burn (Base):  ${burnTxHash}`);
    console.log(`  Minted on Noble: ${formatUnits(usdcAfter, USDC_DECIMALS)} uusdc -> ${nobleAddress}`);
    console.log("==================================================");
    return { burnTxHash, nobleAddress };
  }

  console.log(`\n--- Step 5/5: Swap uusdc -> ${targetDenom} on Noble ---`);
  const swap = await swapUsdc({ amountIn: amount, targetDenom, slippageBps });
  const finalTarget = await getBalance(targetDenom);
  console.log(`[noble] ${targetDenom} balance: ${finalTarget}`);

  console.log("\n==================================================");
  console.log("  DONE");
  console.log(`  Burn (Base):  ${burnTxHash}`);
  console.log(`  Swap (Noble): ${swap.txHash}`);
  console.log("==================================================");

  return { burnTxHash, nobleAddress, swap };
}

export interface BaseToAkashParams {
  /** Human-readable USDC amount, e.g. "1.0". */
  amountUsdc: string;
  /** Akash recipient address (akash1...). */
  akashAddress: string;
}

export interface BaseToAkashResult {
  burnTxHash: string;
  skipSwap: SkipSwapResult;
}

/**
 * Full Base USDC -> Akash AKT flow:
 *  1. Bridge USDC from Base to Noble via CCTP (burn + auto-relay).
 *  2. Skip Go routes Noble USDC -> Osmosis (swap USDC/AKT) -> Akash (native AKT).
 */
export async function baseToAkash(params: BaseToAkashParams): Promise<BaseToAkashResult> {
  const { amountUsdc, akashAddress } = params;

  // Step 1: Bridge Base -> Noble
  const bridgeResult = await baseToNobleSwap({ amountUsdc, targetDenom: NOBLE_USDC_DENOM });

  // Step 2: Skip Go swap Noble USDC -> AKT on Akash
  console.log(`\n--- Step 6: Swap Noble USDC -> AKT via Skip Go ---`);
  const amount = parseUnits(amountUsdc, USDC_DECIMALS);
  const skipSwap = await swapUsdcToAkt({ amountUsdc: amount, akashAddress });

  console.log("\n==================================================");
  console.log("  COMPLETE: Base USDC -> AKT on Akash");
  console.log(`  Burn (Base):  ${bridgeResult.burnTxHash}`);
  console.log(`  AKT out:     ~${skipSwap.estimatedAmountOut} uakt`);
  console.log(`  Receiver:    ${akashAddress}`);
  console.log("==================================================");

  return { burnTxHash: bridgeResult.burnTxHash, skipSwap };
}

/**
 * Noble USDC -> AKT on Akash (skip the Base->Noble bridge, useful when USDC is already on Noble).
 */
export async function nobleToAkash(params: {
  amountUsdc: string;
  akashAddress: string;
}): Promise<SkipSwapResult> {
  const amount = parseUnits(params.amountUsdc, USDC_DECIMALS);
  return swapUsdcToAkt({ amountUsdc: amount, akashAddress: params.akashAddress });
}
