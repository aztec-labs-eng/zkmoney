import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src")
const walletFeatures = resolve(src, "../../wallet-features/src")
/** The line by which wallet-features' Hermes check (scripts/hermes-check.mjs) skips a file. */
const MARKER = /^\/\/ hermes-check:.*$/m
const IMPORT = /["']@obsidion\/wallet-features\/([^"']+)["']/g

test("the app imports no wallet-features file that runs only in the page or that the Hermes check skips", () => {
  const check = readFileSync(resolve(walletFeatures, "../scripts/hermes-check.mjs"), "utf8")
  assert.ok(check.includes(`const MARKER = ${MARKER}`), "match the Hermes check's MARKER")
  const imports = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file))
    .flatMap((file) =>
      [...readFileSync(join(src, file), "utf8").matchAll(IMPORT)].map(([, path]) => ({
        file,
        path,
      })),
    )
  for (const { file, path } of imports) {
    assert.doesNotMatch(
      path,
      /^(engine|flows)\//,
      `${file}: ${path} runs in the wallet page, not in Hermes`,
    )
    const shared = readFileSync(join(walletFeatures, `${path}.ts`), "utf8")
    assert.doesNotMatch(shared, MARKER, `${file}: wallet-features' Hermes check skips ${path}`)
  }
})
