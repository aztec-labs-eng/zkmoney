/**
 * Sign-in after a reload times out when Aztec's sqlite-opfs store cannot open: SQLITE_CORRUPT
 * (aztec-labs-eng/aztec-node#578) or SQLITE_CANTOPEN (aztec-labs-eng/aztec-node#551). Both fixes
 * ship after @aztec-labs v6.0.0. Delete this file when the wallet moves past it; a test enforces that.
 */
export function knownSqliteFlake(log: string): boolean {
  const plain = log.replace(/\u001b\[[0-9;]*m/g, "")
  // CI stops a suite at its first failure, so output after the last passed test is the failed test's.
  const lastPass = [...plain.matchAll(/^\s*✓ .*$/gm)].pop()
  const text = lastPass ? plain.slice(lastPass.index + lastPass[0].length) : plain
  return (
    /store open: .*SQLITE_(?:CORRUPT|CANTOPEN)/.test(text) &&
    /TimeoutError: locator\.click: Timeout \d+ms exceeded\.\s+Call log:\s+- waiting for getByTestId\('sign-in-show-passkeys'\)/.test(
      text,
    )
  )
}
