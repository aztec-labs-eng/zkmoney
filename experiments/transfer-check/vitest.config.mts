import { fileURLToPath } from "node:url"

// The demo is not a workspace member: resolve its bare imports as the sdk package does.
const sdkEntry = fileURLToPath(new URL("../../packages/sdk/src/index.ts", import.meta.url))
const here = fileURLToPath(new URL(".", import.meta.url))

// Plain object: vitest/config does not resolve from this directory.
export default {
  root: here,
  resolve: { conditions: ["source"] },
  plugins: [
    {
      name: "resolve-from-sdk",
      enforce: "pre",
      resolveId(id, importer, opts) {
        if (!importer?.startsWith(here) || id.startsWith(".") || id.startsWith("/")) return null
        return this.resolve(id, sdkEntry, { ...opts, skipSelf: true })
      },
    },
  ],
  test: {
    include: ["demo.sandbox.ts"],
    environment: "node",
    reporters: ["verbose"],
    hookTimeout: 9999999,
    testTimeout: 9999999,
    pool: "forks",
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
  },
}
