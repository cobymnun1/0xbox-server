import type { ChainSDK } from "./sdk.js";
import { closeDeployment } from "./deploy.js";

const trackedDseqs = new Set<number>();
let registeredSdk: ChainSDK | null = null;
let registeredAddress: string | null = null;
let shutdownInProgress = false;

export function trackDeployment(dseq: number): void {
  trackedDseqs.add(dseq);
}

export function untrackDeployment(dseq: number): void {
  trackedDseqs.delete(dseq);
}

export function registerShutdownHandler(sdk: ChainSDK, address: string): void {
  registeredSdk = sdk;
  registeredAddress = address;

  const handler = async () => {
    if (shutdownInProgress) return;
    shutdownInProgress = true;

    console.log("\nShutdown signal received. Closing tracked deployments...");

    const dseqs = [...trackedDseqs];
    for (const dseq of dseqs) {
      await closeDeployment(sdk, address, dseq);
    }
    trackedDseqs.clear();

    console.log("Deployments closed during shutdown.");
    process.exit(0);
  };

  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);
}

export async function cleanupAll(): Promise<void> {
  if (!registeredSdk || !registeredAddress) return;

  const dseqs = [...trackedDseqs];
  for (const dseq of dseqs) {
    await closeDeployment(registeredSdk, registeredAddress, dseq);
  }
  trackedDseqs.clear();
}
