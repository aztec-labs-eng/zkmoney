/**
 * expo-router deep-link interceptor.
 *
 * Paylink deeplinks — `zkmoney://claim/<hash>#<key>` (custom scheme) and
 * `https://claim.zk.money/<hash>#<key>` (universal link) — carry their AES key
 * in the URL **fragment**, which expo-router drops when it extracts a route
 * path. The router can't match them (there's no `claim/[hash]` route, and the
 * key is gone anyway) and would otherwise render its built-in **"Unmatched
 * Route"** screen.
 *
 * We swallow them here: returning `null` means "no redirection", so expo-router
 * leaves the current screen alone. The real claim is handled by
 * `usePaylinkDeeplink`, which reads the FULL raw URL (fragment intact) via
 * react-native's `Linking.getInitialURL` / `url` event — a path independent of
 * this expo-router hook (which only sees the router-extracted/string form).
 *
 * `path` is the full URL string for both the cold-launch initial URL and warm
 * `url` events. Anything that isn't a paylink is passed through unchanged so
 * normal `wallet-mobile://` / handshake (`<tag>.zk.money/connect`) routing is
 * unaffected.
 */
export function redirectSystemPath({
  path,
}: {
  path: string | null
  initial: boolean
}): string | null {
  if (path && isPaylinkDeeplink(path)) return null
  return path
}

function isPaylinkDeeplink(path: string): boolean {
  return (
    path.startsWith("zkmoney://") ||
    path.includes("claim.zk.money/") ||
    /^\/?claim\//.test(path)
  )
}
