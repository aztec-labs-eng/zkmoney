import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import type { RegistrationSchedule } from "@obsidion/core/types"
import type { RegistrationAsks } from "@obsidion/front-core"

function bigintEnv(raw: string | undefined, fallback: bigint): bigint {
  if (!raw) return fallback
  try {
    return BigInt(raw)
  } catch {
    return fallback
  }
}

// Read as literals: Vite substitutes `import.meta.env.X` at build time, and a computed key is not
// substituted at all.
/**
 * What a registration of each kind is asked to deposit here, in base units:
 * `VITE_REGISTRATION_ASK_DEPOSIT_TOTAL` / `VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL` else the
 * core constant. A build-time figure, so every prompt has it before any read lands.
 */
export const registrationAsks: RegistrationAsks = {
  standard: bigintEnv(
    import.meta.env.VITE_REGISTRATION_ASK_DEPOSIT_TOTAL,
    REGISTRATION_ASK_DEPOSIT_TOTAL.standard,
  ),
  earned_tag: bigintEnv(
    import.meta.env.VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL,
    REGISTRATION_ASK_DEPOSIT_TOTAL.earned_tag,
  ),
}

/**
 * A schedule whose floor outgrew the standard ask is misconfigured; each one read or signed says
 * so. An earned ask under the floor is quoted on the standard schedule instead.
 */
export function reportShortAsk(schedule: RegistrationSchedule): void {
  const floor = registrationFloor(schedule)
  const total = registrationAsks.standard
  if (floor > total)
    console.error(
      `the standard registration deposit this build asks for (${total}) does not cover this ` +
        `deployment's floor (${floor}); raise VITE_REGISTRATION_ASK_DEPOSIT_TOTAL`,
    )
}
