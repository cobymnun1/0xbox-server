import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { getNobleClient, getBalance } from "./noble.js";
import { NOBLE_USDC_DENOM, getNobleMnemonic } from "./config.js";

// Noble -> Osmosis transfer channel
const NOBLE_TO_OSMOSIS_CHANNEL = "channel-1";
// Osmosis -> Akash transfer channel
const OSMOSIS_TO_AKASH_CHANNEL = "channel-1";

const IBC_TRANSFER_TYPE_URL = "/ibc.applications.transfer.v1.MsgTransfer";

interface PfmForwardMemo {
  forward: {
    receiver: string;
    port: string;
    channel: string;
    timeout: string;
    retries: number;
  };
}

function buildPfmMemo(akashReceiver: string): string {
  const memo: PfmForwardMemo = {
    forward: {
      receiver: akashReceiver,
      port: "transfer",
      channel: OSMOSIS_TO_AKASH_CHANNEL,
      timeout: "10m",
      retries: 2,
    },
  };
  return JSON.stringify(memo);
}

export interface IbcTransferResult {
  txHash: string;
  amount: bigint;
  receiver: string;
  route: string;
}

/**
 * Transfers uusdc from the Noble wallet to an Akash address via IBC, using Packet Forward
 * Middleware (PFM) through Osmosis. The transfer is a single signed tx on Noble; PFM on Osmosis
 * forwards the packet to Akash automatically.
 *
 * On Akash, the USDC arrives as the IBC denom: ibc/<hash of transfer/channel-X/uusdc>.
 */
export async function transferToAkash(params: {
  amount: bigint;
  akashAddress: string;
}): Promise<IbcTransferResult> {
  const { amount, akashAddress } = params;
  const { client, address } = await getNobleClient();

  if (!akashAddress.startsWith("akash1")) {
    throw new Error(`Invalid Akash address (must start with akash1): ${akashAddress}`);
  }

  const balance = await getBalance(NOBLE_USDC_DENOM);
  if (balance < amount) {
    throw new Error(
      `Insufficient Noble uusdc: have ${balance}, need ${amount}`,
    );
  }

  const memo = buildPfmMemo(akashAddress);
  // PFM requires the receiver to be a valid bech32 on the intermediate chain (Osmosis).
  // We derive an osmo1 address from the same mnemonic. PFM will override the actual recipient
  // using a hash of sender+channel, so this address is only for bech32 validation.
  const osmosisWallet = await DirectSecp256k1HdWallet.fromMnemonic(getNobleMnemonic(), { prefix: "osmo" });
  const [osmosisAccount] = await osmosisWallet.getAccounts();
  const osmosisReceiver = osmosisAccount.address;

  // Timeout: 30 minutes from now (nanoseconds)
  const timeoutTimestamp = BigInt(Date.now() + 30 * 60 * 1000) * 1_000_000n;

  const msg = {
    typeUrl: IBC_TRANSFER_TYPE_URL,
    value: {
      sourcePort: "transfer",
      sourceChannel: NOBLE_TO_OSMOSIS_CHANNEL,
      token: { denom: NOBLE_USDC_DENOM, amount: amount.toString() },
      sender: address,
      receiver: osmosisReceiver,
      timeoutHeight: { revisionNumber: 0n, revisionHeight: 0n },
      timeoutTimestamp,
      memo,
      encoding: "",
    },
  };

  const route = `Noble(${NOBLE_TO_OSMOSIS_CHANNEL}) -> Osmosis(PFM ${OSMOSIS_TO_AKASH_CHANNEL}) -> Akash`;
  console.log(`[ibc] Transferring ${amount} uusdc to ${akashAddress}`);
  console.log(`[ibc] Route: ${route}`);
  console.log(`[ibc] PFM memo: ${memo}`);

  const result = await client.signAndBroadcast(address, [msg], "auto");
  if (result.code !== 0) {
    throw new Error(`IBC MsgTransfer failed (code ${result.code}): ${result.rawLog}`);
  }

  console.log(`[ibc] Transfer submitted: ${result.transactionHash}`);
  console.log(`[ibc] Funds will arrive on Akash once both IBC packets relay (~30-60s typical).`);

  return { txHash: result.transactionHash, amount, receiver: akashAddress, route };
}
