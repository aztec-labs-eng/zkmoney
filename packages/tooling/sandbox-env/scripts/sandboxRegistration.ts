import { REGISTRATION_SCHEDULE_DEFAULTS, registrationFloor } from "@obsidion/core/constants"

export const SANDBOX_REGISTRATION_MIN = REGISTRATION_SCHEDULE_DEFAULTS.standard.min
export const SANDBOX_REGISTRATION_FEE = REGISTRATION_SCHEDULE_DEFAULTS.standard.fee
export const SANDBOX_REGISTRATION_EARNED_MIN = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag.min

export interface SandboxRegistrationAmounts {
  min: bigint
  fee: bigint
  ask: bigint
  earnedMin: bigint
  sweepFee: bigint
  earnedAsk: bigint
}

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
    const floor = registrationFloor(schedule)
    if (floor > ask) {
      throw new Error(
        `the ${kind} registration floor (${floor}) exceeds the deposit asked for (${ask}); every ` +
          "deposit of the ask would be refused",
      )
    }
  }
}
