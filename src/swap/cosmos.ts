import { pad, bytesToHex, type Hex } from "viem";
import { fromBech32 } from "@cosmjs/encoding";

/** Converts a bech32 Cosmos address to a left-padded 32-byte hex string for CCTP mintRecipient. */
export function cosmosAddressToBytes32(address: string): Hex {
  const { data } = fromBech32(address);
  return pad(bytesToHex(data), { size: 32 });
}
