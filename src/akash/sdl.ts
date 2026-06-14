import {
  generateManifest,
  generateManifestVersion,
  yaml,
  type SDLInput,
} from "@akashnetwork/chain-sdk";
import {
  STREAMER_IMAGE,
  CONTROL_TOKEN,
  SUNSHINE_USER,
  SUNSHINE_PASS,
  computeMaxUactPerBlock,
  MAX_USD_PER_HOUR,
} from "../config.js";

export interface SdlResult {
  sdl: ReturnType<typeof yaml>;
  groups: any;
  groupSpecs: any;
  hash: Uint8Array;
}

export interface DeploySpec {
  gpuModel: string;
  cpuUnits: number;
  memoryGi: number;
  storageGi: number;
}

export async function buildSdl(spec: DeploySpec): Promise<SdlResult> {
  const maxUactPerBlock = computeMaxUactPerBlock(MAX_USD_PER_HOUR);

  const env = [
    "RESOLUTION=1920x1080",
    "DISPLAY_NUM=99",
    "ENABLE_COMPOSITOR=1",
  ];
  if (CONTROL_TOKEN) {
    env.push(`CONTROL_TOKEN=${CONTROL_TOKEN}`);
  }
  if (SUNSHINE_USER && SUNSHINE_PASS) {
    env.push(`SUNSHINE_USER=${SUNSHINE_USER}`);
    env.push(`SUNSHINE_PASS=${SUNSHINE_PASS}`);
  }

  const sdl = yaml<SDLInput>`
---
version: "2.0"
services:
  streamer:
    image: ${STREAMER_IMAGE}
    env: ${env}
    expose:
      - port: 47984
        as: 47984
        proto: tcp
        to:
          - global: true
      - port: 47989
        as: 47989
        proto: tcp
        to:
          - global: true
      - port: 47990
        as: 47990
        proto: tcp
        to:
          - global: true
      - port: 48010
        as: 48010
        proto: tcp
        to:
          - global: true
      - port: 48080
        as: 48080
        proto: tcp
        to:
          - global: true
      - port: 47998
        as: 47998
        proto: udp
        to:
          - global: true
      - port: 47999
        as: 47999
        proto: udp
        to:
          - global: true
      - port: 48000
        as: 48000
        proto: udp
        to:
          - global: true
      - port: 48002
        as: 48002
        proto: udp
        to:
          - global: true
profiles:
  compute:
    streamer:
      resources:
        cpu:
          units: ${spec.cpuUnits}
        memory:
          size: ${spec.memoryGi}Gi
        storage:
          - size: ${spec.storageGi}Gi
        gpu:
          units: 1
          attributes:
            vendor:
              nvidia:
                - model: ${spec.gpuModel}
  placement:
    akash:
      pricing:
        streamer:
          denom: uact
          amount: ${maxUactPerBlock}
deployment:
  streamer:
    akash:
      profile: streamer
      count: 1
`;

  const manifest = generateManifest(sdl);
  if (!manifest.ok) {
    throw new Error(`SDL validation failed for ${spec.gpuModel}: ${JSON.stringify(manifest.value)}`);
  }

  const { groups, groupSpecs } = manifest.value;
  const hash = await generateManifestVersion(groups);

  return { sdl, groups, groupSpecs, hash };
}
