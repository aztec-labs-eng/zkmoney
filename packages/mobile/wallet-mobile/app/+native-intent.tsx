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
 * normal `zkmoney://` / handshake (`<tag>.zk.money/connect`) routing is
 * unaffected.
 *
 * Exception: the WalletConnect return for the Receive-from-Eth and L2→L1
 * withdraw flows. Both live on a (non-default) tab — Receive (`/receive`) and
 * Send (`/payments`) respectively — but the wallet re-opens us via the bare
 * `zkmoney://` redirect, which would otherwise resolve to the default Home
 * tab and strand the user off the flow. When such a flow armed its return
 * (`markReceiveEthReturnPending` / `markWithdrawReturnPending`), route back to
 * the armed tab so the still-mounted overlay resumes. The flags scope this
 * strictly to those flows — the Home deposit flow returns via the same
 * `zkmoney://` URL but never arms a flag, so it keeps landing on Home.
 * Receive-from-Eth is checked FIRST so an active receive flow always wins over a
 * stale withdraw arm (the withdraw flow conversely clears the receive flag on
 * open — see `useWithdrawIntegration`).
 *
 * Paylink deeplinks and the bare WalletConnect return now share the `zkmoney://`
 * scheme, so they are told apart by path: a paylink always carries a `claim`/
 * `request` kind (`zkmoney://claim/…`), the WC return is the bare scheme. The
 * paylink check runs first, so a paylink is swallowed before the WC-return branch.
 */
import { withdrawReturnRoute } from "../src/wallet/pendingWithdrawReturn"
import { isReceiveEthReturnPending } from "../src/wallet/pendingReceiveEthReturn"
import { isPaylinkUrl, paylinkKind } from "../src/utils/paylinkUrl"

export function redirectSystemPath({
  path,
}: {
  path: string | null
  initial: boolean
}): string | null {
  if (path && isPaylinkDeeplink(path)) return null
  if (path && isWalletConnectReturn(path)) {
    // Checked before the withdraw arm: an active Receive-from-Ethereum flow
    // (on the Receive tab) wins over a stale withdraw arm.
    if (isReceiveEthReturnPending()) return "/receive"
    const withdrawRoute = withdrawReturnRoute()
    if (withdrawRoute) return withdrawRoute
  }
  return path
}

function isPaylinkDeeplink(path: string): boolean {
  // `path` is the full URL for a universal link (matched by the `paylink.*.zk.money` host) /
  // custom scheme, or the router-extracted bare path. The bare `zkmoney://` WalletConnect return
  // now shares the scheme, so a custom-scheme link only counts as a paylink when it carries a
  // `claim`/`request` kind (`paylinkKind` is null for the bare return); that return then falls
  // through to the WC-return branch below.
  if (path.startsWith("zkmoney://")) return paylinkKind(path) !== null
  return isPaylinkUrl(path) || /^\/?(claim|request)(\/|#|$)/.test(path)
}

/** The bare native redirect a wallet uses to re-foreground us (APP_METADATA.redirect.native). */
function isWalletConnectReturn(path: string): boolean {
  return path.startsWith("zkmoney://")
}
