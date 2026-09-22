/**
 * The asks in `REGISTRATION_ASK_DEPOSIT_TOTAL` must clear the floors of the schedules the account
 * service signs, read from the secrets manifest's defaults, after the stablecoin swap's worst-case
 * loss. The portal cut and the swap's slippage bound come from the vendored oxide pin, imported
 * rather than read as text so a renamed export fails loudly.
 */

import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { REGISTRATION_SWEEP_FEE } from "@oxide/l1-contracts"
import {
  profileFor,
  REGISTRATION_SWAP_MAX_SLIPPAGE_BPS,
} from "../../../vendor/oxide/yarn-project/deploy-lib/src/deployment_env_profile.js"
import { REGISTRATION_ASK_DEPOSIT_TOTAL, registrationFloor } from "@obsidion/core/constants"
import type { RegistrationKind, RegistrationSchedule } from "@obsidion/core/types"

const cut = BigInt(profileFor("staging").fpcFundingCut)

/** The schedule the account service signs when its secrets are left at the manifest defaults. */
function manifestSchedules(): Record<RegistrationKind, RegistrationSchedule> {
  const manifest = JSON.parse(
    readFileSync(resolve(__dirname, "../../../iac/secrets/manifest.json"), "utf8"),
  ) as { entries: { path: string; default?: string }[] }
  const value = (name: string) => {
    const entry = manifest.entries.find((e) => e.path === `account-service/${name}`)
    if (entry?.default === undefined) throw new Error(`${name} has no manifest default`)
    return BigInt(entry.default)
  }
  return {
    standard: { min: value("ACCOUNT_REGISTRATION_MIN"), fee: value("ACCOUNT_REGISTRATION_FEE") },
    earned_tag: { min: value("ACCOUNT_REGISTRATION_EARNED_MIN"), fee: REGISTRATION_SWEEP_FEE },
  }
}

const afterWorstSwap = (ask: bigint) =>
  (ask * (10_000n - REGISTRATION_SWAP_MAX_SLIPPAGE_BPS)) / 10_000n

describe("the registration ask against the schedule the manifest defaults", () => {
  const schedules = manifestSchedules()

  it.each(["standard", "earned_tag"] as const)(
    "%s: the ask clears the signed floor after the swap's worst-case loss",
    (kind) => {
      expect(afterWorstSwap(REGISTRATION_ASK_DEPOSIT_TOTAL[kind])).toBeGreaterThanOrEqual(
        registrationFloor(schedules[kind], cut),
      )
    },
  )

  it("signs fees the relayer's sweep can be paid from", () => {
    expect(schedules.standard.fee).toBeGreaterThanOrEqual(REGISTRATION_SWEEP_FEE)
    expect(schedules.earned_tag.fee).toBeGreaterThanOrEqual(REGISTRATION_SWEEP_FEE)
  })
})
