import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { Secp256k1HdWallet } from "@cosmjs/amino";
import { createChainNodeSDK, createStargateClient } from "@akashnetwork/chain-sdk";
import { AKASH_MNEMONIC, AKASH_RPC, AKASH_GRPC } from "../config.js";

export type ChainSDK = ReturnType<typeof createChainNodeSDK>;

let sdkInstance: ChainSDK | null = null;
let ownerAddress: string | null = null;

export async function initSdk(): Promise<{ sdk: ChainSDK; address: string }> {
  console.log("[sdk] Deriving wallet from mnemonic...");
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(AKASH_MNEMONIC, {
    prefix: "akash",
  });
  const [account] = await wallet.getAccounts();
  ownerAddress = account.address;
  console.log(`[sdk] Wallet address: ${ownerAddress}`);

  console.log(`[sdk] Connecting to RPC: ${AKASH_RPC}`);
  const txSigner = createStargateClient({
    baseUrl: AKASH_RPC,
    signer: wallet,
    defaultGasPrice: "0.025uakt",
  });

  console.log(`[sdk] Connecting to gRPC: ${AKASH_GRPC}`);
  sdkInstance = createChainNodeSDK({
    query: { baseUrl: AKASH_GRPC },
    tx: { signer: txSigner },
  });

  console.log("[sdk] Testing gRPC connection...");
  try {
    const latestBlock = await sdkInstance.cosmos.base.tendermint.v1beta1.getLatestBlock({});
    const height = latestBlock.block?.header?.height;
    console.log(`[sdk] Connected! Latest block height: ${height}`);
  } catch (err: any) {
    console.error(`[sdk] ERROR: gRPC connection failed: ${err.message}`);
    console.error(`[sdk] Check that AKASH_GRPC (${AKASH_GRPC}) is a valid native gRPC endpoint`);
    throw err;
  }

  return { sdk: sdkInstance, address: ownerAddress };
}

export async function checkBalances(sdk: ChainSDK, address: string): Promise<{ uakt: bigint; uact: bigint }> {
  console.log("[balance] Checking wallet balances...");

  let uakt = 0n;
  let uact = 0n;

  try {
    const aktRes = await sdk.cosmos.bank.v1beta1.getBalance({
      address,
      denom: "uakt",
    });
    uakt = BigInt(aktRes.balance?.amount ?? "0");
  } catch {
    console.warn("[balance] Could not query uakt balance");
  }

  try {
    const actRes = await sdk.cosmos.bank.v1beta1.getBalance({
      address,
      denom: "uact",
    });
    uact = BigInt(actRes.balance?.amount ?? "0");
  } catch {
    console.warn("[balance] Could not query uact balance");
  }

  const aktHuman = (Number(uakt) / 1_000_000).toFixed(6);
  const actHuman = (Number(uact) / 1_000_000).toFixed(6);
  console.log(`[balance] AKT: ${aktHuman} | ACT: ${actHuman}`);

  if (uact === 0n && uakt === 0n) {
    console.warn("[balance] WARNING: Wallet has no funds! Deployments will fail.");
    console.warn(`[balance] Fund address: ${address}`);
  } else if (uact < 6_000_000n) {
    console.warn(`[balance] WARNING: Low ACT balance (${actHuman}). Need at least 6 ACT for 3 deployments @ $2 each.`);
  }

  return { uakt, uact };
}

export async function getAminoWallet(): Promise<Secp256k1HdWallet> {
  return Secp256k1HdWallet.fromMnemonic(AKASH_MNEMONIC, { prefix: "akash" });
}

export function getSdk(): ChainSDK {
  if (!sdkInstance) throw new Error("SDK not initialized — call initSdk() first");
  return sdkInstance;
}

export function getOwnerAddress(): string {
  if (!ownerAddress) throw new Error("SDK not initialized — call initSdk() first");
  return ownerAddress;
}
