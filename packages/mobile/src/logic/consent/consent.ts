import type { WalletState } from "../engineClient/engineClient.ts"
import type { EnginePayment } from "../payment/payment.ts"

/**
 * The app asks for the analytics consent once, as the web wallet asks once onboarding ends: to a
 * signed-in account on a phone that never answered, outside the demo. It waits while a sign-in runs
 * or a payment runs its steps, and asks once they end.
 */
export function asksConsent(
  state: WalletState | undefined,
  payment: EnginePayment | undefined,
  demo: boolean,
): boolean {
  if (demo || !state?.account || state.signIn) return false
  if (!state.prefs || state.prefs.analyticsConsent !== undefined) return false
  return (
    !payment || payment.step === "sent" || payment.step === "settled" || payment.step === "failed"
  )
}
