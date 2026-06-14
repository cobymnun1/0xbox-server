import { nobleToAkash } from "./index.js";
import { SWAP_AMOUNT_USDC } from "./config.js";

// Usage: npm run ibc -- [amountUsdc] [akashAddress]
// Falls back to SWAP_AMOUNT_USDC env var for amount.
async function main() {
  const [, , amountArg, akashArg] = process.argv;

  const akashAddress = akashArg ?? process.env.AKASH_RECIPIENT;
  if (!akashAddress) {
    console.error("Usage: npm run ibc -- <amountUsdc> <akashAddress>");
    console.error("  Or set AKASH_RECIPIENT in .env");
    process.exit(1);
  }

  const amountUsdc = amountArg ?? SWAP_AMOUNT_USDC;
  console.log(`Swapping ${amountUsdc} USDC (Noble) -> AKT on Akash (${akashAddress})\n`);
  const result = await nobleToAkash({ amountUsdc, akashAddress });
  console.log(`\nDone! Estimated AKT received: ${(Number(result.estimatedAmountOut) / 1e6).toFixed(4)} AKT`);
}

main().catch((err) => {
  console.error("\n[FATAL]", err?.message ?? err);
  if (err?.cause) console.error("[FATAL] Cause:", err.cause?.message ?? err.cause);
  process.exit(1);
});
