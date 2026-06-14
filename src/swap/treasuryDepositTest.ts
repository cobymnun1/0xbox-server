import { formatUnits, parseUnits } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { base } from "viem/chains";
import {
  BASE_USDC,
  TREASURY_CONTRACT_ADDRESS,
  getBaseMnemonic,
} from "./config.js";
import { createBasePublicClient, createBaseWalletClient } from "./baseClient.js";
import { loadTreasuryArtifact } from "./treasuryAbi.js";

const DEPOSIT_USDC = process.env.TREASURY_TEST_DEPOSIT_USDC ?? "10";

async function main() {
  if (!TREASURY_CONTRACT_ADDRESS) {
    throw new Error("Set TREASURY_CONTRACT_ADDRESS in .env");
  }

  const treasury = TREASURY_CONTRACT_ADDRESS as `0x${string}`;
  const account = mnemonicToAccount(getBaseMnemonic());
  const publicClient = createBasePublicClient();
  const walletClient = createBaseWalletClient(account);
  const treasuryAbi = loadTreasuryArtifact().abi;

  const amount = parseUnits(DEPOSIT_USDC, 6);

  const erc20Abi = [
    {
      type: "function",
      name: "balanceOf",
      inputs: [{ name: "account", type: "address" }],
      outputs: [{ name: "", type: "uint256" }],
      stateMutability: "view",
    },
    {
      type: "function",
      name: "transfer",
      inputs: [{ name: "to", type: "address" }, { name: "amount", type: "uint256" }],
      outputs: [{ name: "", type: "bool" }],
      stateMutability: "nonpayable",
    },
  ] as const;

  const walletUsdc = await publicClient.readContract({
    address: BASE_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [account.address],
  });

  console.log(`Wallet USDC: ${formatUnits(walletUsdc, 6)}`);
  if (walletUsdc < amount) {
    throw new Error(`Need at least ${DEPOSIT_USDC} USDC in BASE wallet`);
  }

  console.log(`Transferring ${DEPOSIT_USDC} USDC to treasury ${treasury}...`);
  const transferHash = await walletClient.writeContract({
    account,
    chain: base,
    address: BASE_USDC,
    abi: erc20Abi,
    functionName: "transfer",
    args: [treasury, amount],
  });
  console.log(`Transfer tx: ${transferHash}`);
  const transferReceipt = await publicClient.waitForTransactionReceipt({ hash: transferHash });
  if (transferReceipt.status !== "success") throw new Error("USDC transfer failed");

  let treasuryUsdc = await publicClient.readContract({
    address: BASE_USDC,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [treasury],
  });

  // Keeper may sweep between transfer confirmation and balance read.
  if (treasuryUsdc === 0n) {
    await new Promise((r) => setTimeout(r, 2000));
    treasuryUsdc = await publicClient.readContract({
      address: BASE_USDC,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [treasury],
    });
  }

  console.log(`Treasury USDC after transfer: ${formatUnits(treasuryUsdc, 6)}`);

  if (treasuryUsdc === 0n) {
    console.log(
      "Treasury USDC is 0 — keeper may have already called sweep(). Check BridgedToNoble on BaseScan.",
    );
    return;
  }

  const threshold = await publicClient.readContract({
    address: treasury,
    abi: treasuryAbi,
    functionName: "bridgeThreshold",
  });

  if (treasuryUsdc < threshold) {
    console.log(
      `Below bridge threshold ${formatUnits(threshold as bigint, 6)} USDC — sweep skipped`,
    );
    return;
  }

  console.log("Calling sweep() to bridge to Noble...");
  const sweepHash = await walletClient.writeContract({
    account,
    chain: base,
    address: treasury,
    abi: treasuryAbi,
    functionName: "sweep",
  });
  console.log(`Sweep tx: ${sweepHash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: sweepHash });
  if (receipt.status !== "success") throw new Error("sweep() failed");

  console.log("\nBridge submitted. If treasury:watch is running, keeper will route Noble USDC -> AKT.");
  console.log(`https://basescan.org/tx/${sweepHash}`);
}

main().catch((err) => {
  console.error("\n[FATAL]", err?.message ?? err);
  process.exit(1);
});
