import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { Secp256k1HdWallet } from "@cosmjs/amino";
import {
  setClientOptions,
  route as skipRoute,
  executeRoute,
  type RouteRequest,
} from "@skip-go/client";
import type { OfflineDirectSigner } from "@cosmjs/proto-signing";
import type { OfflineAminoSigner } from "@cosmjs/amino";
import { getNobleMnemonic, NOBLE_RPC, NOBLE_USDC_DENOM } from "./config.js";

const AKASH_AKT_DENOM = "uakt";
const AKASH_CHAIN_ID = "akashnet-2";
const NOBLE_CHAIN_ID = "noble-1";

const RPC_ENDPOINTS: Record<string, string> = {
  "noble-1": NOBLE_RPC,
  "osmosis-1": "https://osmosis-rpc.polkachu.com",
};

setClientOptions({});

export interface SkipSwapResult {
  amountIn: string;
  estimatedAmountOut: string;
  akashAddress: string;
}

/**
 * Routes Noble USDC → AKT on Akash using Skip Go. Handles the full path:
 * Noble IBC → Osmosis swap → Akash IBC, all in one signed flow.
 */
export async function swapUsdcToAkt(params: {
  amountUsdc: bigint;
  akashAddress: string;
}): Promise<SkipSwapResult> {
  const { amountUsdc, akashAddress } = params;

  const mnemonic = getNobleMnemonic();
  const nobleWallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: "noble" });
  const [nobleAccount] = await nobleWallet.getAccounts();
  const nobleAddress = nobleAccount.address;

  const osmoWallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: "osmo" });
  const [osmoAccount] = await osmoWallet.getAccounts();
  const osmoAddress = osmoAccount.address;

  console.log(`[skip] Noble:   ${nobleAddress}`);
  console.log(`[skip] Osmosis: ${osmoAddress}`);
  console.log(`[skip] Akash:   ${akashAddress}`);
  console.log(`[skip] Routing ${amountUsdc} uusdc (Noble) -> uakt (Akash)...`);

  // Step 1: Get route
  const routeReq: RouteRequest = {
    sourceAssetDenom: NOBLE_USDC_DENOM,
    sourceAssetChainId: NOBLE_CHAIN_ID,
    destAssetDenom: AKASH_AKT_DENOM,
    destAssetChainId: AKASH_CHAIN_ID,
    amountIn: amountUsdc.toString(),
    smartRelay: true,
  };

  const routeResult = await skipRoute(routeReq);
  if (!routeResult) throw new Error("Skip route returned empty result");

  const estOut = routeResult.estimatedAmountOut ?? "?";
  console.log(`[skip] Route found: ~${estOut} uakt (${(Number(estOut) / 1e6).toFixed(4)} AKT)`);
  console.log(`[skip] Steps: ${routeResult.operations?.length ?? 0}, chains: ${routeResult.requiredChainAddresses?.join(", ")}`);

  // Step 2: Build user addresses
  const addressMap: Record<string, string> = {
    [NOBLE_CHAIN_ID]: nobleAddress,
    "osmosis-1": osmoAddress,
    [AKASH_CHAIN_ID]: akashAddress,
  };

  const userAddresses = (routeResult.requiredChainAddresses ?? []).map((chainId) => {
    const address = addressMap[chainId];
    if (!address) throw new Error(`Skip route requires address for unexpected chain: ${chainId}`);
    return { chainId, address };
  });

  // Step 3: Execute route
  console.log("[skip] Executing route...");

  await executeRoute({
    route: routeResult!,
    userAddresses,
    getCosmosSigner: async (chainId) => {
      const prefix = chainId === "noble-1" ? "noble" : chainId === "osmosis-1" ? "osmo" : "akash";
      const directWallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix });
      const aminoWallet = await Secp256k1HdWallet.fromMnemonic(mnemonic, { prefix });
      // Cast required due to cosmjs version mismatch between our deps and skip-go's bundled copy
      return {
        getAccounts: () => directWallet.getAccounts(),
        signDirect: (...args: any[]) => (directWallet as any).signDirect(...args),
        signAmino: (...args: any[]) => (aminoWallet as any).signAmino(...args),
      } as any;
    },
    onTransactionBroadcast: async ({ chainId, txHash }) => {
      console.log(`[skip] Broadcasted on ${chainId}: ${txHash}`);
    },
    onTransactionCompleted: async ({ chainId, txHash }) => {
      console.log(`[skip] Completed on ${chainId}: ${txHash}`);
    },
  });

  console.log(`[skip] Done! AKT arriving at ${akashAddress}`);

  return {
    amountIn: amountUsdc.toString(),
    estimatedAmountOut: estOut,
    akashAddress,
  };
}
