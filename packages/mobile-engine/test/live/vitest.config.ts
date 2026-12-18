import { defineConfig } from "vitest/config"

// The native PXE's lifecycle benchmark on a live network (internal-docs/mobile/native-pxe.md#benchmarks).
// It needs the network and its API key, so `pnpm test` never collects it: run.sh does.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    environment: "node",
    include: ["test/live/lifecycle.live.ts"],
    // The Aztec packages load their JSON artifacts by bare import, which only Vite's transform takes.
    server: { deps: { inline: [/@aztec-labs\//] } },
  },
})
