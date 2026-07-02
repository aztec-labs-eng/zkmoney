/**
 * Module-global signal for the L2→L1 withdraw "Connect your mobile wallet"
 * deep-link return.
 *
 * When the withdraw flow launches an external L1 wallet over WalletConnect to
 * read back its account address (the withdrawal RECIPIENT), the wallet re-opens
 * the app via the bare `wallet-mobile://` redirect (`APP_METADATA.redirect.native`
 * — no path). expo-router resolves that to the DEFAULT tab (Home), which would
 * strand the user off the Send tab (`/payments`) that hosts the flow. The
 * deep-link interceptor (`app/+native-intent.tsx`) reads this signal to instead
 * route the return back to the armed route, where the still-mounted withdraw
 * overlay resumes — its auto-navigate effect lands the recipient form with the
 * connected address as soon as the WC handshake completes.
 *
 * It stores the TARGET ROUTE (not just a boolean) because the withdraw flow is
 * mounted on more than one tab: the Send-tab mount arms `/payments`, while the
 * Home-tab mount needs no redirect (the bare return already resolves to Home)
 * and so never arms.
 *
 * It lives outside React because `redirectSystemPath` runs outside the React
 * tree. One launch can produce SEVERAL `wallet-mobile://` returns (WC session
 * approval, then the WC modal's own re-foreground), so the read is a
 * non-consuming **peek** within a TTL — every return for the round-trip is
 * routed, not just the first.
 *
 * Disarming is what keeps it scoped to this flow only (the Home deposit flow and
 * the Receive-from-Eth flow return via the same `wallet-mobile://` URL and must
 * NOT be redirected to `/payments`). It is disarmed four ways: (1) the withdraw
 * flow clears it on (re)open and close; (2) the Home deposit flow clears it when
 * it opens, so its own return is never hijacked by a stale arm the user
 * abandoned (e.g. cancelled in the wallet and returned via the app-switcher,
 * which fires no deep link); (3) `app/+native-intent.tsx` checks the
 * Receive-from-Eth flag FIRST, so an active receive flow always wins over a
 * stale withdraw arm; (4) the TTL lapses, a backstop for an arm that was never
 * explicitly cleared.
 */

/** How long an arm stays live. Generous — the explicit clears are the real guard. */
const ARM_TTL_MS = 3 * 60 * 1000

let armed: { at: number; route: string } | null = null

/**
 * Arm the redirect — call right before launching the wallet from the withdraw
 * flow. `route` is the expo-router path the return should land on (e.g.
 * `/payments` for the Send-tab mount).
 */
export function markWithdrawReturnPending(route: string): void {
  armed = { at: Date.now(), route }
}

/**
 * Peek (non-consuming): the armed return route if a withdraw wallet return is
 * expected, else null. Self-expires past the TTL. Does NOT clear, so the
 * multiple returns of one connect round-trip are all routed; explicit clears
 * (flow open/close, Home-deposit-flow open) scope it to this flow.
 */
export function withdrawReturnRoute(): string | null {
  if (armed === null) return null
  if (Date.now() - armed.at > ARM_TTL_MS) {
    armed = null
    return null
  }
  return armed.route
}

/**
 * Disarm. Call when the withdraw flow (re)opens or closes, and when the Home
 * deposit flow opens, so an abandoned arm can't hijack an unrelated
 * `wallet-mobile://` return.
 */
export function clearWithdrawReturnPending(): void {
  armed = null
}
