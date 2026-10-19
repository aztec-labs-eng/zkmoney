/**
 * The sandbox's registration pricing and the check a deploy runs on it. Kept apart from
 * deploySandboxOxide.ts so its unit test reaches the arithmetic without the deploy path's
 * Aztec/artifact dependency tree.
 */

import { REGISTRATION_SCHEDULE_DEFAULTS, registrationFloor } from "@obsidion/core/constants"

/**
 * The portal's `FPC_FUNDING_CUT`. Zero here: the sandbox refuels the ClaimFPC directly, so deposited
 * amounts arrive whole and the suites assert on them.
 */
export const SANDBOX_FPC_FUNDING_CUT = 0n

/**
 * The registration schedule. The RegistrationController takes it as immutables and the account
 * service signs the same figures into every SignedTerms grant, so one source keeps the two in step.
 * Mirrors staging, so the sandbox exercises the same gap between floor and ask a real deployment
 * has. The fee must clear the sweep fee, or `RegistrationController._checkPayment` reverts every
 * sweep.
 */
export const SANDBOX_REGISTRATION_MIN = REGISTRATION_SCHEDULE_DEFAULTS.standard.min
export const SANDBOX_REGISTRATION_FEE = REGISTRATION_SCHEDULE_DEFAULTS.standard.fee
/** The earned schedule's minimum. Mirrors staging. */
export const SANDBOX_REGISTRATION_EARNED_MIN = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.min

/**
 * What the deploy resolves off its env before pricing: both schedules, the RegistrationSIPA's
 * sweep fee, and the deposit each kind asks for.
 */
export interface SandboxRegistrationAmounts {
  min: bigint
  fee: bigint
  ask: bigint
  earnedMin: bigint
  sweepFee: bigint
  earnedAsk: bigint
}

/** Refuse a sandbox whose floor on either kind outgrew the deposit the wallets ask for. */
export function assertSandboxRegistrationPricing(amounts: SandboxRegistrationAmounts): void {
  const kinds = [
    { kind: "standard", schedule: { min: amounts.min, fee: amounts.fee }, ask: amounts.ask },
    {
      kind: "earned_tag",
      schedule: { min: amounts.earnedMin, fee: amounts.sweepFee },
      ask: amounts.earnedAsk,
    },
  ]
  for (const { kind, schedule, ask } of kinds) {
    const floor = registrationFloor(schedule, SANDBOX_FPC_FUNDING_CUT)
    if (floor > ask) {
      throw new Error(
        `the ${kind} registration floor (${floor}) exceeds the deposit asked for (${ask}); every ` +
          "deposit of the ask would be refused",
      )
    }
  }
}
