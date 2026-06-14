import { readFileSync } from "node:fs";
import { join } from "node:path";

const artifactPath = join(process.cwd(), "out/OxboxTreasury.sol/OxboxTreasury.json");

export function loadTreasuryArtifact(): { abi: readonly unknown[]; bytecode: { object: string } } {
  const raw = readFileSync(artifactPath, "utf8");
  return JSON.parse(raw) as { abi: readonly unknown[]; bytecode: { object: string } };
}

/** ABI loaded from Foundry artifact (requires `npm run contracts:build` first). */
export const treasuryAbi = loadTreasuryArtifact().abi;
