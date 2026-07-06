/**
 * expo-router deep-link interceptor.
 *
 * Paylink deeplinks — `zkmoney://claim/#<payload>` (custom scheme) and
 * `https://paylink.zk.money/{claim,request}#<payload>` (universal link) — carry
 * their whole payload in the URL **fragment**, which expo-router drops when it
 * extracts a route path. The router can't match them (there's no `claim`/
 * `request` route, and the payload is gone anyway) and would otherwise render
 * its built-in **"Unmatched Route"** screen.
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
 * Exception: the WalletConnect return for the Receive-from-Eth and L2→L1
 * withdraw flows. Both live on a (non-default) tab — Receive (`/receive`) and
 * Send (`/payments`) respectively — but the wallet re-opens us via the bare
 * `wallet-mobile://` redirect, which would otherwise resolve to the default Home
 * tab and strand the user off the flow. When such a flow armed its return
 * (`markReceiveEthReturnPending` / `markWithdrawReturnPending`), route back to
 * the armed tab so the still-mounted overlay resumes. The flags scope this
 * strictly to those flows — the Home deposit flow returns via the same
 * `wallet-mobile://` URL but never arms a flag, so it keeps landing on Home.
 * Receive-from-Eth is checked FIRST so an active receive flow always wins over a
 * stale withdraw arm (the withdraw flow conversely clears the receive flag on
 * open — see `useWithdrawIntegration`).
 */
import { isReceiveEthReturnPending } from "../src/wallet/pendingReceiveEthReturn"
import { withdrawReturnRoute } from "../src/wallet/pendingWithdrawReturn"
import { isPaylinkUrl } from "../src/utils/paylinkUrl"

export function redirectSystemPath({
  path,
}: {
  path: string | null
  initial: boolean
}): string | null {
  if (path && isPaylinkDeeplink(path)) return null
  if (path && isWalletConnectReturn(path)) {
    if (isReceiveEthReturnPending()) return "/receive"
    const withdrawRoute = withdrawReturnRoute()
    if (withdrawRoute) return withdrawRoute
  }
  return path
}

function isPaylinkDeeplink(path: string): boolean {
  // `path` is the full URL for a universal link / custom scheme (matched by `isPaylinkUrl`, which
  // covers every `paylink.*.zk.money` host + `zkmoney://`), or the router-extracted bare path.
  return isPaylinkUrl(path) || /^\/?(claim|request)(\/|#|$)/.test(path)
}

/** The bare native redirect a wallet uses to re-foreground us (APP_METADATA.redirect.native). */
// TODO: this should be zkmoney://, confirm this can be changed without breaking anything
function isWalletConnectReturn(path: string): boolean {
  return path.startsWith("wallet-mobile://")
}
