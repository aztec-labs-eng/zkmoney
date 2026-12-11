import { describe, expect, it } from "vitest"
import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import {
  deploymentSipaRoute,
  sipaIntentName,
  sipaRecordIntent,
  sipaRecordIntentOf,
  sipaRecordRoute,
} from "../../src/oxide/sipaRoute"

const FORWARDING_TABLE = `0x${"fb".repeat(20)}` as Address
const DAI = `0x${"d1".repeat(20)}`
const SUSDS = `0x${"5d".repeat(20)}`
const DEPOSIT_FACTORY = `0x${"d0".repeat(20)}` as Address
const ADD_PASSKEY_FACTORY = `0x${"a4".repeat(20)}` as Address
const TUPLE = {
  forwardingTable: FORWARDING_TABLE,
  depositSIPAFactory: DEPOSIT_FACTORY,
  addPasskeySIPAFactory: ADD_PASSKEY_FACTORY,
  token: SUSDS,
  underlying: SUSDS,
  feeToken: DAI,
} as unknown as OxideEnvTuple

describe("sipaRoute", () => {
  it("names every factory intent a row prices", () => {
    expect(sipaIntentName(SipaIntent.Deposit)).toBe("deposit")
    expect(sipaIntentName(SipaIntent.Registration)).toBe("registration")
    expect(sipaIntentName(SipaIntent.AddPasskey)).toBe("add-passkey")
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1682
    expect(() => sipaIntentName(SipaIntent.None)).toThrow(/no forwarding-table row/)
  })

  it("maps a record's intent to the factory intent its address commits to", () => {
    expect(sipaRecordIntent(undefined)).toBe(SipaIntent.Deposit)
    expect(sipaRecordIntent("registration")).toBe(SipaIntent.Registration)
    expect(sipaRecordIntent("add-passkey")).toBe(SipaIntent.AddPasskey)
  })

  it("records a factory intent only when the wallet pays it", () => {
    expect(sipaRecordIntentOf(SipaIntent.Deposit)).toBeUndefined()
    expect(sipaRecordIntentOf(SipaIntent.Registration)).toBe("registration")
    expect(sipaRecordIntentOf(SipaIntent.AddPasskey)).toBe("add-passkey")
    expect(sipaRecordIntentOf(3 as SipaIntent)).toBeNull()
    expect(sipaRecordIntentOf(SipaIntent.None)).toBeNull()
  })

  it("settles an add-passkey on the fee token's row, whatever token funds it", () => {
    expect(deploymentSipaRoute(TUPLE, SipaIntent.AddPasskey, SUSDS)).toEqual({
      forwardingTable: FORWARDING_TABLE,
      token: DAI,
      rowKey: ADD_PASSKEY_FACTORY,
    })
    expect(deploymentSipaRoute(TUPLE, SipaIntent.Deposit, SUSDS)).toMatchObject({
      token: SUSDS,
      rowKey: DEPOSIT_FACTORY,
    })
  })

  it("routes a recorded add-passkey through its table's AddPasskey row, apart from a deposit's", () => {
    const origin = {
      protocol: "account" as const,
      forwardingTable: FORWARDING_TABLE,
      recoveryAccount: `0x${"aa".repeat(20)}` as Address,
      recoveryCommitment: `0x${"bb".repeat(32)}` as Hex,
      accountFactory: `0x${"cc".repeat(20)}` as Address,
      sipaFactory: `0x${"dd".repeat(20)}` as Address,
      implementation: `0x${"ee".repeat(20)}` as Address,
      intentHash: `0x${"ff".repeat(32)}` as Hex,
      rollupVersion: "1",
      resweepable: false,
    }
    const addPasskey = sipaRecordRoute({ origin, intent: "add-passkey" })
    const deposit = sipaRecordRoute({ origin, intent: undefined })

    expect(addPasskey).toEqual({
      forwardingTable: FORWARDING_TABLE,
      intent: SipaIntent.AddPasskey,
      rowKey: SipaIntent.AddPasskey,
    })
    expect(deposit?.rowKey).toBe(SipaIntent.Deposit)
  })

  it("keys a per-type factory's record by the factory that deployed it", () => {
    const { rollupVersion: _, ...typed } = {
      protocol: "factory" as const,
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
    expect(sipaRecordRoute({ origin: typed, intent: "add-passkey" })).toEqual({
      forwardingTable: FORWARDING_TABLE,
      intent: SipaIntent.AddPasskey,
      rowKey: ADD_PASSKEY_FACTORY,
    })
  })
})
