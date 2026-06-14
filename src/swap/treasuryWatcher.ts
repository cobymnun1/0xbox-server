import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { formatUnits, type Abi } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { base } from "viem/chains";
import {
  BASE_USDC,
  TREASURY_CONTRACT_ADDRESS,
  TREASURY_STATE_FILE,
  TREASURY_WATCH_POLL_MS,
  TREASURY_GAS_RESERVE_BPS,
  NOBLE_USDC_DENOM,
  USDC_DECIMALS,
  AKASH_RECIPIENT,
  getBaseMnemonic,
} from "./config.js";
import { createBasePublicClient, createBaseWalletClient } from "./baseClient.js";
import { assertMnemonicRecipients } from "./treasuryAddresses.js";
import { nobleToAkash } from "./index.js";
import { getBalance, waitForBalance } from "./noble.js";
import { loadTreasuryArtifact } from "./treasuryAbi.js";

const treasuryAbiTyped = loadTreasuryArtifact().abi as Abi;

interface TreasuryState {
  processedBridgeTxHashes: string[];
  lastCheckedBlock: number;
}

function loadState(): TreasuryState {
  const path = join(process.cwd(), TREASURY_STATE_FILE);
  if (!existsSync(path)) {
    return { processedBridgeTxHashes: [], lastCheckedBlock: 0 };
  }
  return JSON.parse(readFileSync(path, "utf8")) as TreasuryState;
}

function saveState(state: TreasuryState): void {
  const path = join(process.cwd(), TREASURY_STATE_FILE);
  writeFileSync(path, JSON.stringify(state, null, 2));
}

function applyGasReserve(amount: bigint): bigint {
  const reserveBps = BigInt(TREASURY_GAS_RESERVE_BPS);
  return (amount * (10_000n - reserveBps)) / 10_000n;
}

async function trySweep(
  account: ReturnType<typeof mnemonicToAccount>,
  treasuryAddress: `0x${string}`,
): Promise<void> {
  const publicClient = createBasePublicClient();
  const walletClient = createBaseWalletClient(account);

  const erc20Abi = [
    {
      type: "function",
      name: "balanceOf",
      stateMutability: "view",
      inputs: [{ name: "account", type: "address" }],
      outputs: [{ name: "", type: "uint256" }],
    },
  ] as const;

  const [usdcBalance, thresholdRaw] = await Promise.all([
    publicClient.readContract({
      address: BASE_USDC,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [treasuryAddress],
    }),
    publicClient.readContract({
      address: treasuryAddress,
      abi: treasuryAbiTyped,
      functionName: "bridgeThreshold",
    }),
  ]);
  const threshold = thresholdRaw as bigint;

  if (usdcBalance < threshold) return;

  console.log(`[keeper] Treasury USDC ${formatUnits(usdcBalance, USDC_DECIMALS)} >= threshold; calling sweep()...`);
  const hash = await walletClient.writeContract({
    account,
    chain: base,
    address: treasuryAddress,
    abi: treasuryAbiTyped,
    functionName: "sweep",
  });
  await publicClient.waitForTransactionReceipt({ hash });
  console.log(`[keeper] sweep() confirmed: ${hash}`);
}

async function handleBridgedAmount(amount: bigint, bridgeTxHash: string): Promise<void> {
  console.log(`[keeper] BridgedToNoble detected: ${formatUnits(amount, USDC_DECIMALS)} USDC (tx ${bridgeTxHash})`);

  const balanceBefore = await getBalance(NOBLE_USDC_DENOM);
  const mintTarget = balanceBefore + amount;
  console.log(`[keeper] Waiting for Noble uusdc >= ${mintTarget} (current ${balanceBefore})...`);
  const balanceAfter = await waitForBalance(NOBLE_USDC_DENOM, mintTarget);
  const minted = balanceAfter - balanceBefore;
  console.log(`[keeper] Noble minted +${formatUnits(minted, USDC_DECIMALS)} uusdc`);

  const swapAmount = applyGasReserve(minted);
  if (swapAmount <= 0n) {
    console.warn("[keeper] Swap amount after gas reserve is zero; skipping Skip route");
    return;
  }

  console.log(`[keeper] Routing ${formatUnits(swapAmount, USDC_DECIMALS)} USDC -> AKT on ${AKASH_RECIPIENT}`);
  const result = await nobleToAkash({
    amountUsdc: formatUnits(swapAmount, USDC_DECIMALS),
    akashAddress: AKASH_RECIPIENT,
  });
  console.log(`[keeper] Skip route complete; estimated ~${(Number(result.estimatedAmountOut) / 1e6).toFixed(4)} AKT`);
}

export async function runTreasuryWatcher(): Promise<void> {
  if (!TREASURY_CONTRACT_ADDRESS) {
    throw new Error("Set TREASURY_CONTRACT_ADDRESS in .env");
  }

  await assertMnemonicRecipients();

  const treasuryAddress = TREASURY_CONTRACT_ADDRESS as `0x${string}`;
  const account = mnemonicToAccount(getBaseMnemonic());
  const publicClient = createBasePublicClient();

  let state = loadState();
  if (state.lastCheckedBlock === 0) {
    state.lastCheckedBlock = Number(await publicClient.getBlockNumber()) - 1;
    saveState(state);
  }

  console.log(`[keeper] Watching ${treasuryAddress} from block ${state.lastCheckedBlock}`);
  console.log(`[keeper] Akash recipient: ${AKASH_RECIPIENT}`);

  for (;;) {
    try {
      await trySweep(account, treasuryAddress);

      const latestBlock = Number(await publicClient.getBlockNumber());
      if (latestBlock > state.lastCheckedBlock) {
        const logs = await publicClient.getContractEvents({
          address: treasuryAddress,
          abi: treasuryAbiTyped,
          eventName: "BridgedToNoble",
          fromBlock: BigInt(state.lastCheckedBlock + 1),
          toBlock: BigInt(latestBlock),
        });

        for (const log of logs) {
          const txHash = log.transactionHash;
          if (!txHash || state.processedBridgeTxHashes.includes(txHash)) continue;

          const amount = (log.args as { amount: bigint }).amount ?? 0n;
          await handleBridgedAmount(amount, txHash);
          state.processedBridgeTxHashes.push(txHash);
          saveState(state);
        }

        state.lastCheckedBlock = latestBlock;
        saveState(state);
      }
    } catch (err) {
      console.error("[keeper] Poll error:", (err as Error)?.message ?? err);
    }

    await new Promise((r) => setTimeout(r, TREASURY_WATCH_POLL_MS));
  }
}
