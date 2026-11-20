import { describe, expect, it } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import {
  deploymentSipaRoute,
  sipaRecordIntent,
  sipaRecordIntentOf,
  sipaRecordRoute,
  sipaRouteKey,
} from "../../src/oxide/sipaRoute"

const FORWARDING_TABLE = `0x${"fb".repeat(20)}` as Address
const DAI = `0x${"d1".repeat(20)}`
const SUSDS = `0x${"5d".repeat(20)}`
const DEPOSIT_FACTORY = `0x${"f1".repeat(20)}` as Address
const ADD_PASSKEY_FACTORY = `0x${"f4".repeat(20)}` as Address
const TUPLE = {
  forwardingTable: FORWARDING_TABLE,
  token: SUSDS,
  underlying: SUSDS,
  feeToken: DAI,
  depositSIPAFactory: DEPOSIT_FACTORY,
  addPasskeySIPAFactory: ADD_PASSKEY_FACTORY,
} as unknown as OxideEnvTuple

describe("sipaRoute", () => {
  it.each([
    [undefined, "deposit"],
    ["registration", "registration"],
    ["add-passkey", "add-passkey"],
  ] as const)("maps the record intent %s to the row intent %s and back", (record, row) => {
    expect(sipaRecordIntent(record)).toBe(row)
    expect(sipaRecordIntentOf(row)).toBe(record)
  })

  it("settles an add-passkey on the fee token's row of its factory, whatever token funds it", () => {
    expect(deploymentSipaRoute(TUPLE, "add-passkey", SUSDS)).toEqual({
      forwardingTable: FORWARDING_TABLE,
      token: DAI,
      sipaFactory: ADD_PASSKEY_FACTORY,
    })
    expect(deploymentSipaRoute(TUPLE, "deposit", SUSDS)).toMatchObject({
      token: SUSDS,
      sipaFactory: DEPOSIT_FACTORY,
    })
    expect(() => deploymentSipaRoute(TUPLE, "registration")).toThrow(/registration SIPA factory/)
  })

  it("routes a recorded SIPA through its origin's table and factory, one key per factory", () => {
    const origin = {
      protocol: "account" as const,
      forwardingTable: FORWARDING_TABLE,
      recoveryAccount: `0x${"aa".repeat(20)}` as Address,
      recoveryCommitment: `0x${"bb".repeat(32)}` as Hex,
      accountFactory: `0x${"cc".repeat(20)}` as Address,
      sipaFactory: ADD_PASSKEY_FACTORY,
      implementation: `0x${"ee".repeat(20)}` as Address,
      intentHash: `0x${"ff".repeat(32)}` as Hex,
      rollupVersion: "1",
      resweepable: false,
    }
    const addPasskey = sipaRecordRoute({ origin, intent: "add-passkey" })
    const deposit = sipaRecordRoute({
      origin: { ...origin, sipaFactory: DEPOSIT_FACTORY },
      intent: undefined,
    })

    expect(addPasskey).toEqual({
      forwardingTable: FORWARDING_TABLE,
      sipaFactory: ADD_PASSKEY_FACTORY,
      intent: "add-passkey",
    })
    expect(sipaRouteKey(addPasskey!)).not.toBe(sipaRouteKey(deposit!))
  })
})
