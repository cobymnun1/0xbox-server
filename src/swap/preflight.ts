import { createPublicClient, http, formatEther, formatGwei, formatUnits, parseUnits } from "viem";
import { base } from "viem/chains";
import { getBaseAddress, getUsdcBalance } from "./base.js";
import { getNobleClient, getBalance } from "./noble.js";
import { BASE_RPC, NOBLE_USDC_DENOM, NOBLE_USDN_DENOM, USDC_DECIMALS, SWAP_AMOUNT_USDC } from "./config.js";

// Rough gas budget for the two Base txs (ERC-20 approve + depositForBurnWithCaller).
const APPROX_BASE_GAS = 55_000n + 165_000n;

async function main() {
  let ok = true;

  console.log("=== Base ===");
  const baseAddr = getBaseAddress();
  const pub = createPublicClient({ chain: base, transport: http(BASE_RPC) });
  const [eth, usdc, fees] = await Promise.all([
    pub.getBalance({ address: baseAddr }),
    getUsdcBalance(),
    pub.estimateFeesPerGas(),
  ]);
  const gasCost = APPROX_BASE_GAS * fees.maxFeePerGas;
  const wantUsdc = parseUnits(SWAP_AMOUNT_USDC, USDC_DECIMALS);

  console.log(`addr:          ${baseAddr}`);
  console.log(`ETH:           ${formatEther(eth)}`);
  console.log(`USDC:          ${formatUnits(usdc, USDC_DECIMALS)}`);
  console.log(`gas price:     ${formatGwei(fees.maxFeePerGas)} gwei`);
  console.log(`est gas cost:  ~${formatEther(gasCost)} ETH (approve + burn)`);

  if (usdc < wantUsdc) {
    console.log(`  [FAIL] USDC balance < swap amount (${SWAP_AMOUNT_USDC})`);
    ok = false;
  }
  if (eth < gasCost) {
    console.log(`  [FAIL] ETH balance < estimated gas (top up ${baseAddr})`);
    ok = false;
  }

  console.log("\n=== Noble ===");
  const { client, address } = await getNobleClient();
  const acct = await client.getAccount(address);
  const [uusdc, uusdn] = await Promise.all([getBalance(NOBLE_USDC_DENOM), getBalance(NOBLE_USDN_DENOM)]);

  console.log(`addr:          ${address}`);
  console.log(`exists:        ${acct ? `yes (#${acct.accountNumber})` : "no (Circle's mint will create it)"}`);
  console.log(`uusdc:         ${formatUnits(uusdc, USDC_DECIMALS)}`);
  console.log(`uusdn:         ${formatUnits(uusdn, 6)}`);
  console.log("  [info] Circle auto-relay mints uusdc to this address (no Noble pre-funding needed).");
  console.log("  [info] The optional swap pays its gas from the freshly minted uusdc.");

  console.log(`\n${ok ? "PREFLIGHT OK" : "PREFLIGHT HAS FAILURES (see above)"}`);
  if (!ok) process.exit(1);
}

main().catch((e) => {
  console.error("[preflight error]", e?.message ?? e);
  process.exit(1);
});
