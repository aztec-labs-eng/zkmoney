import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Coverage gate.
//
// The SDK's substantive tests live under `test/` and require a running Aztec
// sandbox (TokenService, PaylinkService, ObsidionWallet — all spin up
// PXE and execute real contract calls). Those are not part of the default
// `pnpm test` run; they need infra. The `scripts/` directory holds the
// sandbox-free unit tests (selector parity, hash helpers, etc.).
//
// Two consequences:
//   1. Coverage measured from `pnpm test:coverage` (sandbox-free) is
//      naturally low — most of `src/` is sandbox-gated.
//   2. The 80% target is meaningful only when sandbox-driven runs contribute
//      to the metric, which requires a CI sandbox harness.
//
// We wire the gate infrastructure here so `--coverage` works and produces a
// report, but don't enforce thresholds yet. Bump these in lockstep with
// either adding sandbox-driven coverage to CI or adding more sandbox-free
// unit coverage.
export default defineConfig({
  // testnet/xmtp-transfer-lifecycle.testnet.test.ts deep-imports front-core
  // source (SDK sits below front-core in the dep graph). Those files use the
  // `src/*` tsconfig alias defined in packages/front-core/tsconfig.json.
  resolve: {
    alias: {
      src: path.resolve(__dirname, "../front-core/src"),
    },
  },
  test: {
    globals: true,
    environment: "node",
    reporters: ["verbose"],
    include: ["test/**/*.test.{js,ts}", "scripts/**/*.test.{js,ts}", "src/**/*.test.{js,ts}"],
    exclude: ["test/sandbox/**/*.relayer.test.ts"],
    // Integration tests deploy contracts and spin up a real PXE; the default
    // 10s hook/test timeouts trip CI long before setup finishes.
    hookTimeout: 9999999,
    testTimeout: 9999999,
    // Integration tests share a single Aztec sandbox and PXE on-disk state;
    // `alpha_paylink_deposit.test.ts` also patches + recompiles paylink_email
    // sources, which is not safe to overlap with other tests. Running files
    // sequentially keeps tests deterministic and avoids worker crashes when
    // multiple PXE instances race on the same data directory / vk cache.
    pool: "forks",
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    fileParallelism: false,
    server: {
      deps: {
        inline: [/@aztec\/accounts/],
      },
    },
    onConsoleLog() {
      if (process.env.HIDE_CONSOLE_LOGS === "true") {
        return false
      }
      return true
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/*.d.ts",
        "src/test.ts",
      ],
      // No `thresholds` block — see comment above. Enforcing the 80% target
      // depends on adding sandbox-driven coverage to CI.
    },
  },
})
