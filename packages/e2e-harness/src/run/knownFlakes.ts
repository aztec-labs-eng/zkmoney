export function knownSqliteFlake(log: string): boolean {
  const plain = log.replace(/\u001b\[[0-9;]*m/g, "")
  const lastPass = [...plain.matchAll(/^\s*✓ .*$/gm)].pop()
  const text = lastPass ? plain.slice(lastPass.index + lastPass[0].length) : plain
  return (
    /store open: .*SQLITE_(?:CORRUPT|CANTOPEN)/.test(text) &&
    /TimeoutError: locator\.click: Timeout \d+ms exceeded\.\s+Call log:\s+- waiting for getByTestId\('sign-in-show-passkeys'\)/.test(
      text,
    )
  )
}
