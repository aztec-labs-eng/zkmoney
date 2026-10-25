import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { knownSqliteFlake } from "../src/run/knownFlakes.ts"

// Excerpts of CI runs 40001530804 (SQLITE_CORRUPT) and 40051658603 (SQLITE_CANTOPEN).
const corrupt =
  "Error while retrying pxe store open: { [SqliteCorruptionError: SQLITE_CORRUPT: sqlite3 result code 11: database disk image is malformed] }"
const cantOpen =
  "Error while retrying wallet store open: Error: SQLITE_CANTOPEN: sqlite3 result code 14: unable to open database file"
const signInTimeout = `TimeoutError: locator.click: Timeout 180000ms exceeded.
Call log:
  - waiting for getByTestId('sign-in-show-passkeys').or(getByRole('button', { name: 'Unlock with passkey' })).first()`

test("only a sign-in timeout after the store failed to open is the known flake", () => {
  assert.equal(knownSqliteFlake(`${corrupt}\n${signInTimeout}`), true)
  assert.equal(knownSqliteFlake(`\u001b[31m${cantOpen}\u001b[0m\n${signInTimeout}`), true)
  assert.equal(knownSqliteFlake(signInTimeout), false)
  assert.equal(knownSqliteFlake(`${corrupt}\nError: expect(received).toBe(expected)`), false)
  const closed = signInTimeout.replace(
    "TimeoutError: locator.click: Timeout 180000ms exceeded.",
    "Error: locator.click: Target page, context or browser has been closed",
  )
  assert.equal(knownSqliteFlake(`${corrupt}\n${closed}`), false)
  const earlierPass = "  ✓  1 [wallet] › e2e/onboarding/session.spec.ts:20:1 › signs in (9.8s)"
  assert.equal(knownSqliteFlake(`${corrupt}\n${earlierPass}\n${signInTimeout}`), false)
  assert.equal(knownSqliteFlake(`${earlierPass}\n${corrupt}\n${signInTimeout}`), true)
})

test("the wallet still pins @aztec-labs v6.0.0; delete knownFlakes.ts when it moves", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../../web-wallet/package.json", import.meta.url), "utf8"),
  )
  const pins = { ...manifest.devDependencies, ...manifest.dependencies }
  assert.equal(pins["@aztec-labs/kv-store"], "v6.0.0")
  assert.equal(pins["@aztec-labs/sqlite3mc-wasm"], "v6.0.0")
})
