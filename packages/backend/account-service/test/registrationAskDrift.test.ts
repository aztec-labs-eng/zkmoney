/**
 * The asks in `REGISTRATION_ASK_DEPOSIT_TOTAL` must clear the floors of the schedules the account
 * service signs, read from the secrets manifest's defaults, after the stablecoin swap's worst-case
 * loss. The portal cut is the largest one the vendored oxide pin's bridge seeds deploy, and the
 * swap's slippage bound comes from its `ThreePoolLib.sol`, both read as text.
 */

import { readdirSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { REGISTRATION_SWEEP_FEE } from "@oxide/l1-contracts"
import {
  REGISTRATION_ASK_DEPOSIT_TOTAL,
  REGISTRATION_SCHEDULE_DEFAULTS,
  SIPA_SWAP_MAX_SLIPPAGE_BPS,
  registrationFloor,
} from "@obsidion/core/constants"
import type { RegistrationKind, RegistrationSchedule } from "@obsidion/core/types"

const OXIDE = resolve(__dirname, "../../../../vendor/oxide")
const threePoolLibSource = readFileSync(
  resolve(OXIDE, "l1-contracts/src/periphery/ThreePoolLib.sol"),
  "utf8",
)

/** The largest `fpcFundingCut` across oxide's bridge seeds. */
function maxSeedFpcFundingCut(): bigint {
  const seeds = resolve(OXIDE, "environments/deployments/seeds")
  const cuts = readdirSync(seeds).flatMap((environment) => {
    const bridges = resolve(seeds, environment, "bridges")
    let files: string[]
    try {
      files = readdirSync(bridges).filter((file) => file.endsWith(".json"))
    } catch {
      return []
    }
    return files.map((file) => {
      const seed = JSON.parse(readFileSync(resolve(bridges, file), "utf8")) as {
        deployment?: { fpcFundingCut?: unknown }
      }
      const cut = seed.deployment?.fpcFundingCut
      if (typeof cut !== "string" || !/^\d+$/.test(cut)) {
        throw new Error(`oxide bridge seed ${environment}/${file} no longer declares fpcFundingCut`)
      }
      return BigInt(cut)
    })
  })
  if (cuts.length === 0) throw new Error("oxide commits no bridge seeds")
  return cuts.reduce((max, cut) => (cut > max ? cut : max))
}

function swapSlippageBps(source: string): bigint {
  const match = /uint256 internal constant SWAP_MAX_SLIPPAGE_BPS = (\d+);/.exec(source)
  if (!match) throw new Error("oxide ThreePoolLib no longer declares SWAP_MAX_SLIPPAGE_BPS")
  return BigInt(match[1]!)
}

const oxidePolicy = {
  fpcFundingCut: maxSeedFpcFundingCut(),
  slippageBps: swapSlippageBps(threePoolLibSource),
}

/** The schedule the account service signs when its secrets are left at the manifest defaults. */
function manifestSchedules(): Record<RegistrationKind, RegistrationSchedule> {
  const manifest = JSON.parse(
    readFileSync(resolve(__dirname, "../../../../iac/secrets/manifest.json"), "utf8"),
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

const afterWorstSwap = (ask: bigint) => (ask * (10_000n - oxidePolicy.slippageBps)) / 10_000n

describe("the registration ask against the schedule the manifest defaults", () => {
  const schedules = manifestSchedules()

  it("pins the swap's slippage bound by name", () => {
    expect(() =>
      swapSlippageBps(threePoolLibSource.replace("SWAP_MAX_SLIPPAGE_BPS", "RENAMED_SLIPPAGE_BPS")),
    ).toThrow("no longer declares SWAP_MAX_SLIPPAGE_BPS")
  })

  it("prices the swap with the slippage bound ThreePoolLib enforces", () => {
    expect(SIPA_SWAP_MAX_SLIPPAGE_BPS).toBe(oxidePolicy.slippageBps)
  })

  it.each(["standard", "earned_tag"] as const)(
    "%s: the ask clears the signed floor after the swap's worst-case loss",
    (kind) => {
      expect(afterWorstSwap(REGISTRATION_ASK_DEPOSIT_TOTAL[kind])).toBeGreaterThanOrEqual(
        registrationFloor(schedules[kind], oxidePolicy.fpcFundingCut),
      )
    },
  )

  it("defaults the manifest to core's REGISTRATION_SCHEDULE_DEFAULTS", () => {
    expect(schedules).toEqual(REGISTRATION_SCHEDULE_DEFAULTS)
  })

  it("signs fees the relayer's sweep can be paid from", () => {
    expect(schedules.standard.fee).toBeGreaterThanOrEqual(REGISTRATION_SWEEP_FEE)
    expect(schedules.earned_tag.fee).toBeGreaterThanOrEqual(REGISTRATION_SWEEP_FEE)
  })
})
