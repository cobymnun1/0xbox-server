import { Registry, type GeneratedType } from "@cosmjs/proto-signing";
import { defaultRegistryTypes } from "@cosmjs/stargate";
import { BinaryReader, BinaryWriter } from "cosmjs-types/binary";
import { Coin } from "cosmjs-types/cosmos/base/v1beta1/coin";

export const MSG_RECEIVE_MESSAGE_TYPE_URL = "/circle.cctp.v1.MsgReceiveMessage";
export const MSG_SWAP_TYPE_URL = "/noble.swap.v1.MsgSwap";

// circle.cctp.v1.MsgReceiveMessage { from: string=1, message: bytes=2, attestation: bytes=3 }
export interface MsgReceiveMessage {
  from: string;
  message: Uint8Array;
  attestation: Uint8Array;
}

export const MsgReceiveMessage = {
  typeUrl: MSG_RECEIVE_MESSAGE_TYPE_URL,
  encode(message: MsgReceiveMessage, writer: BinaryWriter = BinaryWriter.create()): BinaryWriter {
    if (message.from !== "") writer.uint32(10).string(message.from);
    if (message.message.length !== 0) writer.uint32(18).bytes(message.message);
    if (message.attestation.length !== 0) writer.uint32(26).bytes(message.attestation);
    return writer;
  },
  decode(input: BinaryReader | Uint8Array, length?: number): MsgReceiveMessage {
    const reader = input instanceof BinaryReader ? input : new BinaryReader(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const message = createBaseReceiveMessage();
    while (reader.pos < end) {
      const tag = reader.uint32();
      switch (tag >>> 3) {
        case 1:
          message.from = reader.string();
          break;
        case 2:
          message.message = reader.bytes();
          break;
        case 3:
          message.attestation = reader.bytes();
          break;
        default:
          reader.skipType(tag & 7);
          break;
      }
    }
    return message;
  },
  fromPartial(object: Partial<MsgReceiveMessage>): MsgReceiveMessage {
    return {
      from: object.from ?? "",
      message: object.message ?? new Uint8Array(),
      attestation: object.attestation ?? new Uint8Array(),
    };
  },
};

function createBaseReceiveMessage(): MsgReceiveMessage {
  return { from: "", message: new Uint8Array(), attestation: new Uint8Array() };
}

// noble.swap.v1.Route { poolId: uint64=1, denomTo: string=2 }
export interface Route {
  poolId: bigint;
  denomTo: string;
}

export const Route = {
  typeUrl: "/noble.swap.v1.Route",
  encode(message: Route, writer: BinaryWriter = BinaryWriter.create()): BinaryWriter {
    if (message.poolId !== 0n) writer.uint32(8).uint64(message.poolId);
    if (message.denomTo !== "") writer.uint32(18).string(message.denomTo);
    return writer;
  },
  decode(input: BinaryReader | Uint8Array, length?: number): Route {
    const reader = input instanceof BinaryReader ? input : new BinaryReader(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const message: Route = { poolId: 0n, denomTo: "" };
    while (reader.pos < end) {
      const tag = reader.uint32();
      switch (tag >>> 3) {
        case 1:
          message.poolId = reader.uint64();
          break;
        case 2:
          message.denomTo = reader.string();
          break;
        default:
          reader.skipType(tag & 7);
          break;
      }
    }
    return message;
  },
  fromPartial(object: Partial<Route>): Route {
    return {
      poolId: object.poolId ?? 0n,
      denomTo: object.denomTo ?? "",
    };
  },
};

// noble.swap.v1.MsgSwap { signer: string=1, amount: Coin=2, routes: repeated Route=3, min: Coin=4 }
export interface MsgSwap {
  signer: string;
  amount: Coin;
  routes: Route[];
  min: Coin;
}

export const MsgSwap = {
  typeUrl: MSG_SWAP_TYPE_URL,
  encode(message: MsgSwap, writer: BinaryWriter = BinaryWriter.create()): BinaryWriter {
    if (message.signer !== "") writer.uint32(10).string(message.signer);
    if (message.amount !== undefined) Coin.encode(message.amount, writer.uint32(18).fork()).ldelim();
    for (const route of message.routes) {
      Route.encode(route, writer.uint32(26).fork()).ldelim();
    }
    if (message.min !== undefined) Coin.encode(message.min, writer.uint32(34).fork()).ldelim();
    return writer;
  },
  decode(input: BinaryReader | Uint8Array, length?: number): MsgSwap {
    const reader = input instanceof BinaryReader ? input : new BinaryReader(input);
    const end = length === undefined ? reader.len : reader.pos + length;
    const message: MsgSwap = {
      signer: "",
      amount: Coin.fromPartial({}),
      routes: [],
      min: Coin.fromPartial({}),
    };
    while (reader.pos < end) {
      const tag = reader.uint32();
      switch (tag >>> 3) {
        case 1:
          message.signer = reader.string();
          break;
        case 2:
          message.amount = Coin.decode(reader, reader.uint32());
          break;
        case 3:
          message.routes.push(Route.decode(reader, reader.uint32()));
          break;
        case 4:
          message.min = Coin.decode(reader, reader.uint32());
          break;
        default:
          reader.skipType(tag & 7);
          break;
      }
    }
    return message;
  },
  fromPartial(object: Partial<MsgSwap>): MsgSwap {
    return {
      signer: object.signer ?? "",
      amount: object.amount ? Coin.fromPartial(object.amount) : Coin.fromPartial({}),
      routes: object.routes?.map((r) => Route.fromPartial(r)) ?? [],
      min: object.min ? Coin.fromPartial(object.min) : Coin.fromPartial({}),
    };
  },
};

export const swapRegistryTypes: ReadonlyArray<[string, GeneratedType]> = [
  [MSG_RECEIVE_MESSAGE_TYPE_URL, MsgReceiveMessage as GeneratedType],
  [MSG_SWAP_TYPE_URL, MsgSwap as GeneratedType],
];

export function createSwapRegistry(): Registry {
  return new Registry([...defaultRegistryTypes, ...swapRegistryTypes]);
}
