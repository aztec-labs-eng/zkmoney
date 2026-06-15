import { defineConfig } from "vitest/config"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))

/**
 * Dedicated config for the mobile-fork stealth-derivation parity gate.
 *
 * It runs ONLY `test/stealth-derivation-parity.mobile.test.ts`, which imports the
 * real mobile `@aztec/foundation` fork's compiled `dest/` (`Fr` + `sha256ToField`)
 * by path. The fork's modules import `@aztec/bb.js` at the top level (resolving to
 * the JSI/native bb-rn fork on device, which drags react-native and won't load in
 * Node). We alias `@aztec/bb.js` to a tiny stub so the fork's pure-JS arithmetic
 * loads in Node — the native bits (`Fr.sqrt`, `randomBytes`) are provably off the
 * derive path. See `test/mobile-parity/aztec-bb-stub.mjs`.
 *
 * Kept separate from the main `vitest.config.ts` so this alias never leaks into the
 * normal (upstream-foundation) suites.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@aztec/bb.js": resolve(HERE, "test/mobile-parity/aztec-bb-stub.mjs"),
    },
  },
  test: {
    include: ["test/stealth-derivation-parity.mobile.test.ts"],
  },
})
