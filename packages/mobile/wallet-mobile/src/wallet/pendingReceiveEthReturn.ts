/**
 * Module-global signal for the Receive-from-Eth deep-link return.
 *
 * When the "Receive from an Ethereum address" flow launches an external wallet
 * over WalletConnect, the wallet re-opens the app via the bare `wallet-mobile://`
 * redirect (`APP_METADATA.redirect.native` — no path). expo-router resolves that
 * to the DEFAULT tab (Home), which would drop the user off the Receive tab that
 * hosts the flow. The deep-link interceptor (`app/+native-intent.tsx`) reads this
 * flag to instead route the return back to the Receive tab, where the
 * still-mounted overlay resumes at the amount (or detail) step.
 *
 * It lives outside React because `redirectSystemPath` runs outside the React
 * tree. One launch can produce SEVERAL `wallet-mobile://` returns (WC session
 * approval, then again for the chain switch + the transfer signing during the
 * send), so the read is a non-consuming **peek** within a TTL — every return for
 * the round-trip is routed, not just the first.
 *
 * Disarming is what keeps it scoped to this flow only (the Home deposit flow
 * returns via the same `wallet-mobile://` URL and must NOT be redirected). It is
 * disarmed three ways: (1) the Receive-from-Eth flow clears it on (re)open and
 * close; (2) the Home deposit flow clears it when it opens, so its own return is
 * never hijacked by a stale arm the user abandoned (e.g. cancelled in the wallet
 * and returned via the app-switcher, which fires no deep link); (3) the TTL
 * lapses, a backstop for an arm that was never explicitly cleared.
 */

/** How long an arm stays live. Generous — the explicit clears are the real guard. */
const ARM_TTL_MS = 3 * 60 * 1000

let armedAt: number | null = null

/** Arm the redirect — call right before launching the wallet from the Receive-from-Eth flow. */
export function markReceiveEthReturnPending(): void {
  armedAt = Date.now()
}

/**
 * Peek (non-consuming): true if a Receive-from-Eth wallet return is expected.
 * Self-expires past the TTL. Does NOT clear, so the multiple returns of one send
 * round-trip are all routed; explicit clears (flow open/close, Home-flow open)
 * scope it to this flow.
 */
export function isReceiveEthReturnPending(): boolean {
  if (armedAt === null) return false
  if (Date.now() - armedAt > ARM_TTL_MS) {
    armedAt = null
    return false
  }
  return true
}

/**
 * Disarm. Call when the Receive-from-Eth flow (re)opens or closes, and when the
 * Home deposit flow opens, so an abandoned arm can't hijack an unrelated
 * `wallet-mobile://` return.
 */
export function clearReceiveEthReturnPending(): void {
  armedAt = null
}
