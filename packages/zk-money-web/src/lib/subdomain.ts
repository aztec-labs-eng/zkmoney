// Extract the `{name}` label from the page host.
//
// The page is served at `{name}.<baseDomain>` — `baseDomain` is `dev.zk.money`
// on the v1 dev tier and `zk.money` once promoted to the apex. We strip the
// configured base suffix and require the remainder to be a single label.
//
// Only the hostname is read (never the path/fragment), so a handshake link
// opened in a browser — `{name}.zk.money/connect#<handle>.<key>` — resolves by
// its subdomain `name` and the blob is ignored (plan R5). Returns `null` for the
// bare apex (no name) or a foreign host.
export function parseSubdomainTag(hostname: string, baseDomain: string): string | null {
  // Lowercase + drop a trailing FQDN dot (`alice.zk.money.` -> `alice.zk.money`).
  const host = hostname.trim().toLowerCase().replace(/\.$/, "")
  const base = baseDomain.trim().toLowerCase().replace(/^\.|\.$/g, "")

  if (!host || !base) return null
  if (host === base) return null // apex, no name

  const suffix = `.${base}`
  if (!host.endsWith(suffix)) return null // foreign host

  const label = host.slice(0, -suffix.length)
  // Must be exactly one label: non-empty and dot-free.
  if (!label || label.includes(".")) return null

  return label
}
