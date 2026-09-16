import { fileURLToPath } from "node:url"
import type { BuildOptions } from "esbuild"

export const factsLambdaBuildOptions: BuildOptions = {
  entryPoints: [fileURLToPath(new URL("../src/api/aws/facts-worker.ts", import.meta.url))],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  // Operational diagnostics match allowlisted constructor names after bundling.
  keepNames: true,
  external: ["pg-native"],
  logLevel: "info",
}
