import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  CORE_REGISTRATION_FEE,
  CORE_REGISTRATION_MIN,
} from "../src/registration/registrationFee"

/**
 * This package takes no workspace dependencies, so its copy of the registration amounts cannot be
 * imported from `@obsidion/core/constants` — it is retyped. Nothing else notices when the two
 * disagree: the campaign would simply quote a different price from the wallet for the same
 * registration, which is what happened when core's split was transposed.
 *
 * So read core's source and compare. Reading rather than importing keeps the dependency-free
 * property intact while still failing loudly on drift.
 */
const CORE_CONSTANTS = join(__dirname, "../../core/src/constants/index.ts")

function coreConstant(name: string): bigint {
  const source = readFileSync(CORE_CONSTANTS, "utf8")
  const match = source.match(new RegExp(`export const ${name} = (\\d+)n \\* 10n \\*\\* (\\d+)n`))
  if (!match) throw new Error(`${name} not found in ${CORE_CONSTANTS}, or its shape changed`)
  return BigInt(match[1]) * 10n ** BigInt(match[2])
}

describe("registration amounts mirror @obsidion/core/constants", () => {
  it("carries core's minimum", () => {
    expect(CORE_REGISTRATION_MIN).toBe(coreConstant("REGISTRATION_MIN"))
  })

  it("carries core's fee", () => {
    expect(CORE_REGISTRATION_FEE).toBe(coreConstant("REGISTRATION_FEE"))
  })

  it("keeps the fee the larger half, so an earned tag saves the fee and still owes the minimum", () => {
    expect(CORE_REGISTRATION_FEE).toBeGreaterThan(CORE_REGISTRATION_MIN)
  })
})
