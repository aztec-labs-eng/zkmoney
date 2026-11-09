/**
 * Two decisions the deposit gateway makes without the chain: which nonces are spent, read off this wallet's own salts,
 * and what an address shown earlier still publishes once it no longer re-derives.
 */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getAddress, type Hex } from "viem"
import {
  buildDepositIntent,
  deriveSelfSipaSecret,
  deriveSequentialSelfSipaSecret,
} from "@obsidion/sdk"
import type { SIPADepositRecord } from "@obsidion/front-core"
import {
  NONCE_GAP_LIMIT,
  nonceFloor,
  publishInputsFromRecord,
} from "../src/features/deposit/sipaGateway"

const KEY = new Fr(0x5e1fn)
const salt = (nonce: number, key = KEY) => deriveSequentialSelfSipaSecret(key, nonce).toString()

describe("nonceFloor", () => {
  it("is one past the highest nonce whose salt this wallet's events already carry", () => {
    expect(nonceFloor(new Set([salt(0), salt(1)]), KEY)).toBe(2)
  })

  it("looks past a gap of unbroadcast nonces", () => {
    expect(nonceFloor(new Set([salt(0), salt(2)]), KEY)).toBe(3)
    expect(nonceFloor(new Set([salt(NONCE_GAP_LIMIT - 1)]), KEY)).toBe(NONCE_GAP_LIMIT)
  })

  it("stops after NONCE_GAP_LIMIT unused nonces", () => {
    expect(nonceFloor(new Set([salt(1), salt(1 + NONCE_GAP_LIMIT + 1)]), KEY)).toBe(2)
  })

  it("ignores salts that are not this key's sequential ones: another key, a (day, nonce) salt, or the resolver's", () => {
    const foreign = new Set([
      salt(0, new Fr(7n)),
      deriveSelfSipaSecret(KEY, 20662, 0).toString(),
      Fr.random().toString(),
    ])
    expect(nonceFloor(foreign, KEY)).toBe(0)
  })
})

const SIPA = getAddress(`0x${"ab".repeat(20)}`)
const IMPL = getAddress(`0x${"11".repeat(20)}`)
const FACTORY = getAddress(`0x${"22".repeat(20)}`)
const RECOVERY = getAddress(`0x${"55".repeat(20)}`)
const USER = `0x${"0e".repeat(32)}`
const SECRET = `0x${"03".repeat(32)}`
const COMMITMENT = `0x${"44".repeat(32)}` as Hex
const INTENT = buildDepositIntent({ implementation: IMPL, recipientCommitment: COMMITMENT })
const base = {
  sipaAddress: SIPA,
  recipientL2Address: USER,
  messageSecret: SECRET,
  recipientHash: COMMITMENT,
}
const origin = { sipaFactory: FACTORY, implementation: IMPL, intentHash: INTENT.intentHash }
const record = (over: Record<string, unknown>) =>
  ({ ...base, ...over } as unknown as SIPADepositRecord)

describe("publishInputsFromRecord", () => {
  it("rebuilds a legacy-eoa address's publish inputs from its record alone", () => {
    const inputs = publishInputsFromRecord(
      record({
        origin: {
          ...origin,
          protocol: "legacy-eoa",
          rollupVersion: "7",
          resweepable: true,
          recoveryAddress: RECOVERY,
        },
      }),
    )
    expect(inputs).not.toBeNull()
    expect(inputs!.address).toBe(SIPA)
    expect(inputs!.user.toString()).toBe(USER)
    expect(inputs!.messageSecret.toString()).toBe(SECRET)
    expect(inputs!.intent).toEqual(INTENT)
    expect(inputs!.sipaArgs).toEqual({
      implementation: IMPL,
      intentHash: INTENT.intentHash,
      rollupVersion: 7n,
      resweepable: true,
      recoveryAddress: RECOVERY,
    })
    // The factory the address was derived under travels with it; a broadcast must not pair the
    // args with another one.
    expect(inputs!.candidate).toMatchObject({ protocol: "legacy-eoa", sipaFactory: FACTORY })
  })

  it("carries an account address's recovery commitment", () => {
    const commitment = `0x${"66".repeat(32)}`
    const inputs = publishInputsFromRecord(
      record({
        origin: {
          ...origin,
          protocol: "account",
          rollupVersion: "7",
          resweepable: true,
          recoveryCommitment: commitment,
          recoveryAccount: RECOVERY,
          accountFactory: FACTORY,
        },
      }),
    )
    expect(inputs!.sipaArgs).toMatchObject({ recoveryCommitment: commitment, rollupVersion: 7n })
    expect("recoveryAddress" in inputs!.sipaArgs).toBe(false)
  })

  it("has nothing to publish without the origin, or when the record's intent does not match", () => {
    expect(publishInputsFromRecord(null)).toBeNull()
    expect(publishInputsFromRecord(record({}))).toBeNull()
    const mismatched = { ...origin, intentHash: `0x${"77".repeat(32)}` }
    expect(
      publishInputsFromRecord(
        record({
          origin: {
            ...mismatched,
            protocol: "legacy-eoa",
            rollupVersion: "7",
            resweepable: false,
            recoveryAddress: RECOVERY,
          },
        }),
      ),
    ).toBeNull()
  })
})
