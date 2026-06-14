import { parseUnits, type Abi } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { base } from "viem/chains";
import {
  BASE_USDC,
  BASE_TOKEN_MESSENGER,
  BASE_WETH,
  BASE_SWAP_ROUTER,
  BASE_QUOTER_V2,
  BASE_POOL_MANAGER,
  BASE_V4_QUOTER,
  OXBOX_TOKEN,
  TREASURY_BRIDGE_THRESHOLD_USDC,
  TREASURY_SLIPPAGE_BPS,
  getBaseMnemonic,
} from "./config.js";
import { createBasePublicClient, createBaseWalletClient } from "./baseClient.js";
import { cosmosAddressToBytes32 } from "./cosmos.js";
import { assertMnemonicRecipients } from "./treasuryAddresses.js";
import { discoverOxboxSwapFees } from "./uniswap.js";
import { loadTreasuryArtifact } from "./treasuryAbi.js";

const treasuryArtifact = loadTreasuryArtifact();
const treasuryAbiDeploy = treasuryArtifact.abi as Abi;

async function main() {
  const { nobleAddress } = await assertMnemonicRecipients();
  const fees = await discoverOxboxSwapFees();

  const account = mnemonicToAccount(getBaseMnemonic());
  const publicClient = createBasePublicClient();
  const walletClient = createBaseWalletClient(account);

  const bridgeThreshold = parseUnits(TREASURY_BRIDGE_THRESHOLD_USDC, 6);
  const nobleMintRecipient = cosmosAddressToBytes32(nobleAddress);

  console.log("Deploying OxboxTreasury...");
  console.log(`  Noble recipient: ${nobleAddress}`);
  console.log(`  Threshold: ${TREASURY_BRIDGE_THRESHOLD_USDC} USDC`);
  console.log(`  WETH/USDC V3 fee: ${fees.wethUsdcFee}`);
  console.log(`  OXBOX/WETH V4 fee: ${fees.oxboxV4.fee}`);
  console.log(`  OXBOX/WETH V4 tickSpacing: ${fees.oxboxV4.tickSpacing}`);
  console.log(`  OXBOX/WETH V4 hooks: ${fees.oxboxV4.hooks}`);

  const hash = await walletClient.deployContract({
    account,
    chain: base,
    abi: treasuryAbiDeploy,
    bytecode: treasuryArtifact.bytecode.object as `0x${string}`,
    args: [
      BASE_USDC,
      OXBOX_TOKEN,
      BASE_WETH,
      BASE_SWAP_ROUTER,
      BASE_TOKEN_MESSENGER,
      BASE_QUOTER_V2,
      BASE_POOL_MANAGER,
      BASE_V4_QUOTER,
      nobleMintRecipient,
      bridgeThreshold,
      BigInt(TREASURY_SLIPPAGE_BPS),
      fees.wethUsdcFee,
      fees.oxboxV4.fee,
      fees.oxboxV4.tickSpacing,
      fees.oxboxV4.hooks,
    ],
  });

  console.log(`Deploy tx: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`Deploy failed: ${hash}`);

  const contractAddress = receipt.contractAddress;
  if (!contractAddress) throw new Error("No contract address in receipt");

  console.log("\n==================================================");
  console.log("  OxboxTreasury deployed");
  console.log(`  Address: ${contractAddress}`);
  console.log(`  Set TREASURY_CONTRACT_ADDRESS=${contractAddress} in .env`);
  console.log("==================================================");
}

main().catch((err) => {
  console.error("\n[FATAL]", err?.message ?? err);
  process.exit(1);
});
