import { DirectSecp256k1HdWallet } from "@cosmjs/proto-signing";
import { AKASH_MNEMONIC } from "../config.js";
import {
  EXPECTED_NOBLE_RECIPIENT,
  AKASH_RECIPIENT,
  getNobleMnemonic,
  NOBLE_CHAIN_PREFIX,
} from "./config.js";

/** Verify Noble mint recipient (NOBLE_MNEMONIC) and Akash AKT recipient (AKASH_MNEMONIC). */
export async function assertMnemonicRecipients(): Promise<{ nobleAddress: string; akashAddress: string }> {
  const nobleWallet = await DirectSecp256k1HdWallet.fromMnemonic(getNobleMnemonic(), {
    prefix: NOBLE_CHAIN_PREFIX,
  });
  const [nobleAccount] = await nobleWallet.getAccounts();
  const nobleAddress = nobleAccount.address;

  const akashWallet = await DirectSecp256k1HdWallet.fromMnemonic(AKASH_MNEMONIC, { prefix: "akash" });
  const [akashAccount] = await akashWallet.getAccounts();
  const akashDerived = akashAccount.address;

  if (nobleAddress !== EXPECTED_NOBLE_RECIPIENT) {
    throw new Error(
      `NOBLE_MNEMONIC derives ${nobleAddress}, expected ${EXPECTED_NOBLE_RECIPIENT}`,
    );
  }
  if (akashDerived !== AKASH_RECIPIENT) {
    throw new Error(
      `AKASH_MNEMONIC derives ${akashDerived}, expected AKASH_RECIPIENT ${AKASH_RECIPIENT}`,
    );
  }

  return { nobleAddress, akashAddress: AKASH_RECIPIENT };
}
