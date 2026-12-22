import { realpathSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { describe, expect, it } from "vitest"

const root = path.resolve(import.meta.dirname, "..")
const sdkRoot = realpathSync(path.join(root, "node_modules/@obsidion/sdk"))
const fromFeatures = createRequire(path.join(root, "package.json"))
const fromSdk = createRequire(path.join(sdkRoot, "package.json"))

describe("aztec.js copy", () => {
  it.each(["account", "addresses", "authorization", "contracts", "fields", "tx"])(
    "resolves @aztec-labs/aztec.js/%s to the module sdk loads",
    (subpath) => {
      const specifier = `@aztec-labs/aztec.js/${subpath}`
      expect(realpathSync(fromFeatures.resolve(specifier))).toBe(
        realpathSync(fromSdk.resolve(specifier)),
      )
    },
  )
})
