import { baseToNobleSwap } from "./index.js";
import { SWAP_AMOUNT_USDC, SWAP_TARGET_DENOM, SWAP_SLIPPAGE_BPS } from "./config.js";

// Usage: npm run swap -- [amountUsdc] [targetDenom] [slippageBps]
// Falls back to SWAP_AMOUNT_USDC / SWAP_TARGET_DENOM / SWAP_SLIPPAGE_BPS env vars.
async function main() {
  const [, , amountArg, targetArg, slippageArg] = process.argv;

  const amountUsdc = amountArg ?? SWAP_AMOUNT_USDC;
  const targetDenom = targetArg ?? SWAP_TARGET_DENOM;
  const slippageBps = slippageArg ? Number(slippageArg) : SWAP_SLIPPAGE_BPS;

  await baseToNobleSwap({ amountUsdc, targetDenom, slippageBps });
}

main().catch((err) => {
  console.error("\n[FATAL]", err?.message ?? err);
  if (err?.cause) console.error("[FATAL] Cause:", err.cause?.message ?? err.cause);
  process.exit(1);
});
