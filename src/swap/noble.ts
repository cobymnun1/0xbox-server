import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { SigningStargateClient, GasPrice } from "@cosmjs/stargate";
import { fromHex } from "@cosmjs/encoding";
import {
  NOBLE_RPC,
  NOBLE_CHAIN_PREFIX,
  NOBLE_GAS_PRICE,
  getNobleMnemonic,
  NOBLE_BALANCE_POLL_INTERVAL_MS,
  NOBLE_BALANCE_TIMEOUT_MS,
} from "./config.js";
import { createSwapRegistry, MSG_RECEIVE_MESSAGE_TYPE_URL, type MsgReceiveMessage } from "./proto.js";

export interface NobleClient {
  client: SigningStargateClient;
  address: string;
}

let cached: NobleClient | null = null;

export async function getNobleClient(): Promise<NobleClient> {
  if (cached) return cached;

  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(getNobleMnemonic(), {
    prefix: NOBLE_CHAIN_PREFIX,
  });
  const [account] = await wallet.getAccounts();

  const client = await SigningStargateClient.connectWithSigner(NOBLE_RPC, wallet, {
    registry: createSwapRegistry(),
    gasPrice: GasPrice.fromString(NOBLE_GAS_PRICE),
  });

  cached = { client, address: account.address };
  console.log(`[noble] Wallet address: ${account.address}`);
  return cached;
}

function hexToBytes(hex: string): Uint8Array {
  return fromHex(hex.replace(/^0x/, ""));
}

export async function getBalance(denom: string): Promise<bigint> {
  const { client, address } = await getNobleClient();
  const coin = await client.getBalance(address, denom);
  return BigInt(coin.amount);
}

/**
 * Self-relays a CCTP message to Noble by broadcasting MsgReceiveMessage, which verifies the
 * attestation and mints USDC (uusdc) to our wallet. Fee is auto-estimated; the wallet must already
 * hold a small fee balance (Noble enforces a non-zero minimum gas price).
 */
export async function receiveMessage(attested: { message: string; attestation: string }): Promise<string> {
  const { client, address } = await getNobleClient();

  const value: MsgReceiveMessage = {
    from: address,
    message: hexToBytes(attested.message),
    attestation: hexToBytes(attested.attestation),
  };

  console.log("[noble] Broadcasting MsgReceiveMessage (minting uusdc)...");
  const result = await client.signAndBroadcast(
    address,
    [{ typeUrl: MSG_RECEIVE_MESSAGE_TYPE_URL, value }],
    "auto",
  );

  if (result.code !== 0) {
    throw new Error(`MsgReceiveMessage failed (code ${result.code}): ${result.rawLog}`);
  }
  console.log(`[noble] Mint received: ${result.transactionHash}`);
  return result.transactionHash;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Polls until the wallet's `denom` balance reaches at least `target`. Returns the final balance. */
export async function waitForBalance(denom: string, target: bigint): Promise<bigint> {
  const deadline = Date.now() + NOBLE_BALANCE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const balance = await getBalance(denom);
    if (balance >= target) return balance;
    await sleep(NOBLE_BALANCE_POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out waiting for ${denom} balance to reach ${target}`);
}
