/**
 * QR / link contact-handshake leaf helpers for the CLI.
 *
 * These mirror the canonical mobile helpers in
 * `packages/mobile/wallet-mobile/src/utils/qrPayload.ts` (`buildConnectLink` /
 * `parseConnectLink`) and the format constant from
 * `packages/mobile/wallet-mobile/src/hooks/useQRHandshakeShare.core.ts`
 * (`CONNECT_FORMAT_VERSION`). They are duplicated here — not imported — because the
 * mobile workspace isn't a dependency of the CLI; keep the two in sync if the
 * wire format ever changes. The CLI only needs the pure string plumbing, so the
 * copy is small and dependency-free.
 */

/** The connect format version this build mints. Coupled with the chain segment. */
export const CONNECT_FORMAT_VERSION = "1.0"

/** Both halves of a connect fragment draw from this alphabet, so `.` is an
 * unambiguous delimiter between `<handle>` and `<key>`. */
const CONNECT_TOKEN = /^[A-Za-z0-9_-]+$/

/**
 * Build the encrypted-connect handshake link.
 *
 * Shape: `{name}.zk.money/connect#<handle>.<key>` (or `zk.money/connect#…` when
 * name-less). The fragment carries `<handle>.<key>`; the `<key>` lives ONLY in
 * the `#` fragment so it never reaches the server on a fetch.
 */
export function buildConnectLink(name: string | undefined, handle: string, key: string): string {
  const host = name ? `${name}.zk.money` : "zk.money"
  return `${host}/connect#${handle}.${key}`
}

/**
 * Parse an encrypted-connect handshake link into its parts, or `null` for anything
 * that is not a well-formed `/connect#<handle>.<key>` link. Strict on purpose:
 * a plain `{tag}.zk.money` user link returns `null` here.
 */
export function parseConnectLink(
  payload: string,
): { name?: string; handle: string; key: string } | null {
  if (!payload) return null

  const cleaned = payload.trim().replace(/^@/, "")
  const match = cleaned.match(/^(?:https?:\/\/)?(?:([a-z0-9_-]+)\.)?zk\.money\/connect#(.+)$/i)
  if (!match) return null

  const name = match[1] // undefined for the name-less form
  const fragment = match[2]

  // Split `<handle>.<key>` on the single `.` delimiter (both tokens are dot-free).
  const dot = fragment.indexOf(".")
  if (dot <= 0) return null

  const handle = fragment.slice(0, dot)
  const key = fragment.slice(dot + 1)
  if (!handle || !key) return null
  if (!CONNECT_TOKEN.test(handle) || !CONNECT_TOKEN.test(key)) return null

  return name ? { name, handle, key } : { handle, key }
}

/**
 * The connect `version` is `{format}:{chain}` (e.g. `"1.0:testnet"`). Accept a connect
 * only when its FORMAT part matches the format this build mints; the chain part
 * is intentionally not gated (cross-chain handling is a richer concern).
 */
export function isSupportedConnectVersion(version: string): boolean {
  if (typeof version !== "string" || version.length === 0) return false
  return version.split(":")[0] === CONNECT_FORMAT_VERSION
}
