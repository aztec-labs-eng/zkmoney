import assert from "node:assert/strict"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { test } from "node:test"
import { SQLITE_FLAKE_PIN, sqliteFlakePinned, sqliteSignInFlake } from "../src/run/knownFlakes.ts"

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)))

// Excerpts of CI runs 40001530804 (SQLITE_CORRUPT) and 40051658603 (SQLITE_CANTOPEN).
const corrupt =
  "[browser:error] {module: foundation:retry} {} Error while retrying pxe store open: { [SqliteCorruptionError: SQLITE_CORRUPT: sqlite3 result code 11: database disk image is malformed] name: 'SqliteCorruptionError' }"
const cantOpen =
  "[device A:error] {module: foundation:retry} {} Error while retrying wallet store open: Error: SQLITE_CANTOPEN: sqlite3 result code 14: unable to open database file"
const signInTimeout = `  1) [wallet] › e2e/onboarding/claim.spec.ts:24:1 › onboarding: passkey → deposit-funded claim → home

    TimeoutError: locator.click: Timeout 180000ms exceeded.
    Call log:
      - waiting for getByTestId('sign-in-show-passkeys').or(getByRole('button', { name: 'Unlock with passkey' })).first()
`
const otherFailure = `  1) [wallet] › e2e/savings/balances.spec.ts:40:1 › savings balances

    Error: expect(received).toBe(expected)
`

test("a sign-in timeout after the store failed to open is the known flake", () => {
  assert.equal(sqliteSignInFlake(`${corrupt}\n${signInTimeout}`), true)
  assert.equal(sqliteSignInFlake(`\u001b[31m${cantOpen}\u001b[0m\n${signInTimeout}`), true)
})

test("any other failure still fails the suite", () => {
  assert.equal(sqliteSignInFlake(signInTimeout), false)
  assert.equal(sqliteSignInFlake(`${corrupt}\n${otherFailure}`), false)
  assert.equal(
    sqliteSignInFlake(`${corrupt}\n${signInTimeout}\n${otherFailure.replace("1)", "2)")}`),
    false,
  )
  assert.equal(sqliteSignInFlake(corrupt), false)
})

test(`the wallet still pins @aztec-labs ${SQLITE_FLAKE_PIN}; delete knownFlakes.ts when it moves`, () => {
  assert.equal(sqliteFlakePinned(root), true)
})
