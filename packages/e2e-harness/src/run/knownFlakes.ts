import { readFileSync } from "node:fs"
import { resolve } from "node:path"

/**
 * Sign-in after a reload fails when Aztec's sqlite-opfs store cannot open: SQLITE_CORRUPT
 * (aztec-labs-eng/aztec-node#578) or SQLITE_CANTOPEN (aztec-labs-eng/aztec-node#551). Both fixes
 * ship after this pin. While the wallet pins it, a suite that fails only this way is reported, not
 * failed. Delete this file when the pin moves.
 */
export const SQLITE_FLAKE_PIN = "v6.0.0"
const PINNED = ["@aztec-labs/kv-store", "@aztec-labs/sqlite3mc-wasm"]

const storeOpenFailed =
  /Error while retrying (?:pxe|wallet) store open: .*SQLITE_(?:CORRUPT|CANTOPEN)/
const failure = /^\s+\d+\) \[wallet\] › .*$/gm
const signInTimeout =
  /^\s+\d+\) \[wallet\] › .*\n\s*\n\s+TimeoutError: locator\.click: Timeout \d+ms exceeded\.\n\s+Call log:\n\s+- waiting for getByTestId\('sign-in-show-passkeys'\)/gm

/** Whether the wallet still pins the Aztec packages that carry the SQLite faults. */
export function sqliteFlakePinned(root: string): boolean {
  const manifest = JSON.parse(
    readFileSync(resolve(root, "packages/web-wallet/package.json"), "utf8"),
  )
  const pins = { ...manifest.devDependencies, ...manifest.dependencies }
  return PINNED.every((name) => pins[name] === SQLITE_FLAKE_PIN)
}

/** Whether a failed suite's log shows only sign-in timeouts after the store failed to open. */
export function sqliteSignInFlake(log: string): boolean {
  const text = log.replace(/\u001b\[[0-9;]*m/g, "")
  const failures = text.match(failure)?.length ?? 0
  return (
    failures > 0 &&
    storeOpenFailed.test(text) &&
    (text.match(signInTimeout)?.length ?? 0) === failures
  )
}
