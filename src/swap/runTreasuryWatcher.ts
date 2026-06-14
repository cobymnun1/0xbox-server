import { runTreasuryPipeline } from "./treasuryPipeline.js";

runTreasuryPipeline().catch((err) => {
  console.error("\n[FATAL]", err?.message ?? err);
  process.exit(1);
});
