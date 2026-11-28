/**
 * A shown address's bucket: the record a recorded target names, the key its reads answer, and why
 * capacity is unknown while no store is named.
 */
import { describe, expect, it } from "vitest"
import type { SipaPortalTerms } from "@obsidion/sdk"
import { portalCapacityKey } from "../../../src/oxide/portalCapacityStore"
import type { QueryState } from "../../../src/engine/runtime/query"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"
import {
  targetKeyRead,
  targetRecord,
  targetResolution,
  unprovenPortal,
} from "../../../src/engine/deposits/targetCapacityResolution"

const SIPA = `0x${"5A".repeat(20)}`
const PORTAL = `0x${"a0".repeat(20)}`
const DAI = `0x${"da".repeat(20)}`
const CHAIN_ID = 31337
const KEY = portalCapacityKey({ chainId: CHAIN_ID, portal: PORTAL, token: DAI })
const TERMS = { portal: PORTAL, token: DAI } as SipaPortalTerms
const RECORD = { sipaAddress: SIPA } as SipaDeposit
const UNPROVEN = unprovenPortal("unproven")

const pending: QueryState<never> = { status: "pending", refreshing: false }
const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const failed = (error: unknown): QueryState<never> => ({
  status: "failed",
  error,
  refreshing: false,
})
const view = (
  patch: Partial<{ records: SipaDeposit[]; loaded: boolean; failed: boolean }> = {},
) => ({
  records: [RECORD],
  loaded: true,
  failed: false,
  ...patch,
})

describe("unprovenPortal", () => {
  it("reports an unproven portal as unsupported, with the front's words", () => {
    expect(unprovenPortal("unproven")).toEqual({
      kind: "unsupported",
      reason: "portal-mismatch",
      detail: "unproven",
    })
  })
})

describe("targetRecord", () => {
  it("finds a recorded target's record whatever the address's case", () => {
    const target = { kind: "recorded", sipaAddress: SIPA.toLowerCase() } as const
    expect(targetRecord(target, view())).toEqual({ record: RECORD, recordLoading: false })
  })

  it("waits for the stored records before a missing record counts as missing", () => {
    const target = { kind: "recorded", sipaAddress: `0x${"5b".repeat(20)}` } as const
    expect(targetRecord(target, view({ loaded: false })).recordLoading).toBe(true)
    expect(targetRecord(target, view({ failed: true })).recordLoading).toBe(true)
    expect(targetRecord(target, view())).toEqual({ record: undefined, recordLoading: false })
  })

  it("names no record for a target that is not recorded", () => {
    expect(targetRecord({ kind: "active" }, view({ loaded: false }))).toEqual({
      record: undefined,
      recordLoading: false,
    })
  })
})

describe("targetKeyRead", () => {
  it("takes the active bucket's key once read", () => {
    expect(targetKeyRead(ready(KEY), pending, CHAIN_ID)).toEqual({ key: KEY })
  })

  it("names the key from the recorded row's terms on the wallet's L1", () => {
    expect(targetKeyRead(pending, ready(TERMS), CHAIN_ID)).toEqual({ terms: TERMS, key: KEY })
  })

  it("keeps a failed read's error, and nothing while both still read", () => {
    const error = new Error("down")
    expect(targetKeyRead(failed(error), pending, CHAIN_ID)).toEqual({ error })
    expect(targetKeyRead(pending, failed(error), CHAIN_ID)).toEqual({ error })
    expect(targetKeyRead(pending, pending, CHAIN_ID)).toBeUndefined()
  })
})

describe("targetResolution", () => {
  const facts = { reading: true, recordLoading: false, read: undefined, named: false }

  it("checks while a recorded target's records load, and is missing once nothing can prove it", () => {
    expect(targetResolution({ ...facts, reading: false, recordLoading: true }, UNPROVEN)).toEqual({
      resolution: "pending",
      unknown: { kind: "checking" },
    })
    const missing = targetResolution({ ...facts, reading: false }, UNPROVEN)
    expect(missing.resolution).toBe("missing")
    expect(missing.unknown).toBe(UNPROVEN)
  })

  it("reports a failed key read as unavailable, as an Error", () => {
    const error = new Error("down")
    expect(targetResolution({ ...facts, read: { error } }, UNPROVEN)).toEqual({
      resolution: "failed",
      unknown: { kind: "unavailable", error },
    })
    const wrapped = targetResolution({ ...facts, read: { error: "down" } }, UNPROVEN)
    expect(wrapped.unknown).toEqual({ kind: "unavailable", error: new Error("down") })
  })

  it("checks until the bucket's store is named, then knows nothing is unknown", () => {
    expect(targetResolution({ ...facts, read: { key: KEY } }, UNPROVEN)).toEqual({
      resolution: "pending",
      unknown: { kind: "checking" },
    })
    expect(targetResolution({ ...facts, read: { key: KEY }, named: true }, UNPROVEN)).toEqual({
      resolution: "resolved",
    })
  })
})
