/**
 * What one registration costs.
 *
 * Two prices per kind. The schedule is what the chain enforces — the account service's signed
 * terms, else the RegistrationController's immutable schedule — and its floor decides only whether
 * a deposit is accepted. The ask is what the wallets tell a user to deposit; it sits above the
 * floor so a deposit swapped from another token still clears it, and a depositor of the ask is
 * credited `ask - fee - fpcFundingCut`.
 *
 * Places that restate these figures by hand:
 *
 * - `iac/docs/{staging,prod}-deploy-runbook.md` schedule snippets
 * - `iac/secrets/manifest.json` schedule defaults
 * - `packages/backend/account-service/.env.example`
 * - `packages/backend/scripts/sandboxRegistration.ts` sandbox constants
 * - `packages/launch-campaign-web/src/registration/registrationFee.ts` tag price default
 * - `packages/desktop-download-web/content/{get-started.md,limits.md,faq.json}`
 * - `packages/web-wallet/scripts/ui-capture/plans/{registration-terms,insets}.json` step names
 */

import type { RegistrationKind, RegistrationSchedule } from "../types/registration.js"

/** The deposit each kind is asked for, 18-dp DAI. */
export const REGISTRATION_ASK_DEPOSIT_TOTAL: Record<RegistrationKind, bigint> = {
  standard: 15n * 10n ** 18n,
  earned_tag: 5n * 10n ** 18n,
}

/**
 * The least a deposit on this schedule may be for the chain to take it.
 *
 * Three contracts price a deposit `D` against a schedule of minimum `M` and fee `F`, and the
 * portal's `FPC_FUNDING_CUT` `C`:
 *
 * - `RegistrationController._checkPayment` requires `D >= M + F`
 * - `Pool.relayedDeposit` requires `D > F`, the sweep fee being carved out of `F`
 * - `OxidePortal.deposit` requires `D - F > C`
 *
 * So a deposit is accepted exactly when it reaches `F + max(M, C + 1)`.
 */
export function registrationFloor(schedule: RegistrationSchedule, fpcFundingCut: bigint): bigint {
  const overCut = fpcFundingCut + 1n
  return schedule.fee + (schedule.min > overCut ? schedule.min : overCut)
}
