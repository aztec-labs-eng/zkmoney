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
 *
 * Exception: the WalletConnect return for the Receive-from-Eth flow. That flow
 * lives on the (non-default) Receive tab, but the wallet re-opens us via the
 * bare `wallet-mobile://` redirect, which would otherwise resolve to the default
 * Home tab and strand the user off the flow. When that flow armed the return
 * (`markReceiveEthReturnPending`), route back to `/receive` so its still-mounted
 * overlay resumes. The flag scopes this strictly to that flow — the Home deposit
 * flow returns via the same `wallet-mobile://` URL but never arms the flag, so it
 * keeps landing on Home.
 */
import { isReceiveEthReturnPending } from "../src/wallet/pendingReceiveEthReturn"

export function redirectSystemPath({
  path,
}: {
  path: string | null
  initial: boolean
}): string | null {
  if (path && isPaylinkDeeplink(path)) return null
  if (path && isWalletConnectReturn(path) && isReceiveEthReturnPending()) {
    return "/receive"
  }
  return path
}

function isPaylinkDeeplink(path: string): boolean {
  return (
    path.startsWith("zkmoney://") ||
    path.includes("claim.zk.money/") ||
    /^\/?claim\//.test(path)
  )
}

/** The bare native redirect a wallet uses to re-foreground us (APP_METADATA.redirect.native). */
function isWalletConnectReturn(path: string): boolean {
  return path.startsWith("wallet-mobile://")
}
