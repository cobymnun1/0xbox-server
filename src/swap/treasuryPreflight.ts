import { parseUnits, formatUnits } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import {
  BASE_WETH,
  BASE_USDC,
  TREASURY_BRIDGE_THRESHOLD_USDC,
  TREASURY_SLIPPAGE_BPS,
  USDC_DECIMALS,
  getBaseMnemonic,
} from "./config.js";
import { createBasePublicClient } from "./baseClient.js";
import { cosmosAddressToBytes32 } from "./cosmos.js";
import { assertMnemonicRecipients } from "./treasuryAddresses.js";
import { discoverOxboxSwapFees, quoteExactInputSingle, quoteOxboxToWethV4 } from "./uniswap.js";
import { loadTreasuryArtifact } from "./treasuryAbi.js";

async function main() {
  console.log("=== Treasury preflight ===\n");

  const { nobleAddress, akashAddress } = await assertMnemonicRecipients();
  console.log(`[ok] Noble address: ${nobleAddress}`);
  console.log(`[ok] Akash address: ${akashAddress}`);

  const fees = await discoverOxboxSwapFees();
  console.log(`[ok] WETH/USDC V3 pool fee: ${fees.wethUsdcFee}`);
  console.log(
    `[ok] OXBOX/WETH V4 pool: fee=${fees.oxboxV4.fee} tickSpacing=${fees.oxboxV4.tickSpacing} hooks=${fees.oxboxV4.hooks}`,
  );

  const sampleEth = parseUnits("0.001", 18);
  try {
    const ethQuote = await quoteExactInputSingle(BASE_WETH, BASE_USDC, sampleEth, fees.wethUsdcFee);
    console.log(`[ok] Quote 0.001 ETH -> ${formatUnits(ethQuote, USDC_DECIMALS)} USDC`);
  } catch {
    console.warn("[warn] V3 QuoterV2 unavailable on RPC — on-chain swaps still use try/catch quotes (minOut may be 0)");
  }

  const sampleOxbox = parseUnits("1000", 18);
  try {
    const wethQuote = await quoteOxboxToWethV4(sampleOxbox, fees.oxboxV4);
    const oxboxUsdcQuote = await quoteExactInputSingle(BASE_WETH, BASE_USDC, wethQuote, fees.wethUsdcFee);
    console.log(
      `[ok] Quote 1000 OXBOX -> ${formatUnits(wethQuote, 18)} WETH -> ${formatUnits(oxboxUsdcQuote, USDC_DECIMALS)} USDC`,
    );
  } catch {
    console.warn("[warn] Could not quote OXBOX swap path via off-chain quoters");
  }

  const account = mnemonicToAccount(getBaseMnemonic());
  const publicClient = createBasePublicClient();
  const ethBalance = await publicClient.getBalance({ address: account.address });
  console.log(`[info] Deployer ${account.address} ETH: ${formatUnits(ethBalance, 18)}`);

  if (ethBalance < parseUnits("0.001", 18)) {
    console.warn("[warn] Low ETH on deployer — need gas for deploy and keeper sweep()");
  }

  const threshold = parseUnits(TREASURY_BRIDGE_THRESHOLD_USDC, USDC_DECIMALS);
  console.log(`[info] Bridge threshold: ${TREASURY_BRIDGE_THRESHOLD_USDC} USDC`);
  console.log(`[info] Slippage bps: ${TREASURY_SLIPPAGE_BPS}`);

  const nobleMintRecipient = cosmosAddressToBytes32(nobleAddress);
  console.log(`[info] Noble mintRecipient bytes32: ${nobleMintRecipient}`);

  const artifact = loadTreasuryArtifact();
  console.log(`[ok] Contract artifact bytecode length: ${artifact.bytecode.object.length / 2 - 1} bytes`);

  console.log("\nPreflight complete. Run: npm run treasury:deploy");
}

main().catch((err) => {
  console.error("\n[FATAL]", err?.message ?? err);
  process.exit(1);
});
