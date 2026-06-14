import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { formatUnits, parseUnits } from "viem";
import {
  AKASH_RECIPIENT,
  BASE_WALLET_BRIDGE_BPS,
  BASE_WALLET_BRIDGE_THRESHOLD_USDC,
  BASE_WALLET_POLL_MS,
  NOBLE_AKASH_POLL_MS,
  NOBLE_USDC_DENOM,
  TREASURY_GAS_RESERVE_BPS,
  TREASURY_PIPELINE_STATE_FILE,
  USDC_DECIMALS,
} from "./config.js";
import {
  depositForBurnToNoble,
  ensureAllowance,
  getBaseAddress,
  getUsdcBalance,
} from "./base.js";
import { assertMnemonicRecipients } from "./treasuryAddresses.js";
import { nobleToAkash } from "./index.js";
import { getBalance } from "./noble.js";

export interface PendingNobleMint {
  expectedMint: string;
  nobleBalanceBefore: string;
  baseTxHash: string;
  createdAt: number;
}

export interface PipelineState {
  pendingNobleMints: PendingNobleMint[];
}

function loadPipelineState(): PipelineState {
  const path = join(process.cwd(), TREASURY_PIPELINE_STATE_FILE);
  if (!existsSync(path)) return { pendingNobleMints: [] };
  return JSON.parse(readFileSync(path, "utf8")) as PipelineState;
}

function savePipelineState(state: PipelineState): void {
  const path = join(process.cwd(), TREASURY_PIPELINE_STATE_FILE);
  writeFileSync(path, JSON.stringify(state, null, 2));
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function applyGasReserve(amount: bigint): bigint {
  const reserveBps = BigInt(TREASURY_GAS_RESERVE_BPS);
  return (amount * (10_000n - reserveBps)) / 10_000n;
}

/** Poll Base wallet USDC; at threshold, bridge configured fraction to Noble via CCTP. */
export async function runBaseWalletBridgeWatcher(nobleAddress: string): Promise<void> {
  const threshold = parseUnits(BASE_WALLET_BRIDGE_THRESHOLD_USDC, USDC_DECIMALS);
  const bridgeBps = BigInt(BASE_WALLET_BRIDGE_BPS);

  console.log(`[base-watch] Wallet ${getBaseAddress()}`);
  console.log(
    `[base-watch] Bridge when USDC >= ${BASE_WALLET_BRIDGE_THRESHOLD_USDC}; send ${Number(bridgeBps) / 100}% to Noble`,
  );

  for (;;) {
    try {
      const state = loadPipelineState();
      if (state.pendingNobleMints.length > 0) {
        await sleep(BASE_WALLET_POLL_MS);
        continue;
      }

      const balance = await getUsdcBalance();
      if (balance < threshold) {
        await sleep(BASE_WALLET_POLL_MS);
        continue;
      }

      const bridgeAmount = (balance * bridgeBps) / 10_000n;
      if (bridgeAmount <= 0n) {
        await sleep(BASE_WALLET_POLL_MS);
        continue;
      }

      const nobleBalanceBefore = await getBalance(NOBLE_USDC_DENOM);
      console.log(
        `[base-watch] USDC ${formatUnits(balance, USDC_DECIMALS)} >= ${BASE_WALLET_BRIDGE_THRESHOLD_USDC}; bridging ${formatUnits(bridgeAmount, USDC_DECIMALS)}...`,
      );

      await ensureAllowance(bridgeAmount);
      const { txHash } = await depositForBurnToNoble({
        amount: bridgeAmount,
        nobleAddress,
      });

      state.pendingNobleMints.push({
        expectedMint: bridgeAmount.toString(),
        nobleBalanceBefore: nobleBalanceBefore.toString(),
        baseTxHash: txHash,
        createdAt: Date.now(),
      });
      savePipelineState(state);
      console.log(`[base-watch] Bridge queued for Noble pickup (tx ${txHash})`);
    } catch (err) {
      console.error("[base-watch] Error:", (err as Error)?.message ?? err);
    }

    await sleep(BASE_WALLET_POLL_MS);
  }
}

/** Poll Noble uusdc; when a pending bridge mint lands, route to AKT on Akash. */
export async function runNobleAkashWatcher(): Promise<void> {
  console.log(`[noble-watch] Akash recipient: ${AKASH_RECIPIENT}`);
  console.log(`[noble-watch] Poll every ${NOBLE_AKASH_POLL_MS / 1000}s for pending CCTP mints`);

  for (;;) {
    try {
      const state = loadPipelineState();
      if (state.pendingNobleMints.length === 0) {
        await sleep(NOBLE_AKASH_POLL_MS);
        continue;
      }

      const nobleBalance = await getBalance(NOBLE_USDC_DENOM);
      const remaining: PendingNobleMint[] = [];

      for (const pending of state.pendingNobleMints) {
        const before = BigInt(pending.nobleBalanceBefore);
        const expected = BigInt(pending.expectedMint);
        const target = before + expected;

        if (nobleBalance < target) {
          const ageMin = ((Date.now() - pending.createdAt) / 60_000).toFixed(1);
          console.log(
            `[noble-watch] Pending mint ${formatUnits(expected, USDC_DECIMALS)} USDC from ${pending.baseTxHash.slice(0, 10)}… (${ageMin}m, Noble ${formatUnits(nobleBalance, USDC_DECIMALS)} / need ${formatUnits(target, USDC_DECIMALS)})`,
          );
          remaining.push(pending);
          continue;
        }

        const minted = nobleBalance - before;
        const swapAmount = applyGasReserve(minted);
        if (swapAmount <= 0n) {
          console.warn("[noble-watch] Mint landed but swap amount after gas reserve is zero");
          continue;
        }

        console.log(
          `[noble-watch] Mint detected (+${formatUnits(minted, USDC_DECIMALS)} uusdc); routing ${formatUnits(swapAmount, USDC_DECIMALS)} -> AKT`,
        );
        const result = await nobleToAkash({
          amountUsdc: formatUnits(swapAmount, USDC_DECIMALS),
          akashAddress: AKASH_RECIPIENT,
        });
        console.log(
          `[noble-watch] Skip complete; ~${(Number(result.estimatedAmountOut) / 1e6).toFixed(4)} AKT (bridge ${pending.baseTxHash})`,
        );
      }

      state.pendingNobleMints = remaining;
      savePipelineState(state);
    } catch (err) {
      console.error("[noble-watch] Error:", (err as Error)?.message ?? err);
    }

    await sleep(NOBLE_AKASH_POLL_MS);
  }
}

/** Balance-based pipeline: Base wallet CCTP bridge + Noble -> Akash (no eth_getLogs). */
export async function runTreasuryPipeline(): Promise<void> {
  const { nobleAddress } = await assertMnemonicRecipients();

  console.log("=== Treasury pipeline (balance polling) ===\n");

  await Promise.all([
    runBaseWalletBridgeWatcher(nobleAddress),
    runNobleAkashWatcher(),
  ]);
}
