import { describe, expect, it, vi } from "vitest"
import type { RecoverPasskeyResult } from "@obsidion/sdk"
import {
  selectRecoveredMsk,
  selectRecoveredMskFrom,
} from "../../src/core/services/selectRecoveredMsk"

// Sentinel "MSK" candidates — selectRecoveredMsk never calls Fr methods; it
// returns the chosen candidate and hands each to `deriveAddress`.
const mskFirst = { tag: "first-msk" } as never
const mskSecond = { tag: "second-msk" } as never

function result(partial: Partial<RecoverPasskeyResult>): RecoverPasskeyResult {
  return {
    authProvider: {} as never,
    credentialId: "cred",
    pubkey: "pub",
    candidates: {},
    preferredSlot: "first",
    hasPersistedSlot: false,
    candidateSource: "webauthn",
    ...partial,
  } as RecoverPasskeyResult
}

describe("selectRecoveredMsk (R10 verify-before-commit)", () => {
  it("test source: commits the single minted candidate WITHOUT an address check", async () => {
    const derive = vi.fn()
    const chosen = await selectRecoveredMsk(
      result({
        candidateSource: "test",
        candidates: { first: mskFirst },
        expectedAddress: undefined,
      }),
      derive,
    )
    expect(chosen).toBe(mskFirst)
    expect(derive).not.toHaveBeenCalled()
  })

  it("webauthn: commits the preferred-slot candidate when its address matches", async () => {
    const derive = vi.fn(async (m: never) => (m === mskSecond ? "0xACCT" : "0xother"))
    const chosen = await selectRecoveredMsk(
      result({
        preferredSlot: "second",
        candidates: { first: mskFirst, second: mskSecond },
        expectedAddress: "0xacct",
      }),
      derive,
    )
    expect(chosen).toBe(mskSecond)
  })

  it("webauthn: falls back to the OTHER slot when the preferred address mismatches (GPM lost-slot)", async () => {
    // preferred "first" mismatches; "second" matches → must fall back.
    const derive = vi.fn(async (m: never) => (m === mskSecond ? "0xacct" : "0xwrong"))
    const chosen = await selectRecoveredMsk(
      result({
        preferredSlot: "first",
        candidates: { first: mskFirst, second: mskSecond },
        expectedAddress: "0xacct",
      }),
      derive,
    )
    expect(chosen).toBe(mskSecond)
  })

  it("webauthn: FAILS CLOSED when no candidate matches the stored address", async () => {
    const derive = vi.fn(async () => "0xnope")
    await expect(
      selectRecoveredMsk(
        result({ candidates: { first: mskFirst, second: mskSecond }, expectedAddress: "0xacct" }),
        derive,
      ),
    ).rejects.toThrow(/does not match the stored account address/i)
  })

  it("webauthn: FAILS CLOSED when expectedAddress is absent (record not yet synced)", async () => {
    const derive = vi.fn()
    await expect(
      selectRecoveredMsk(
        result({ candidates: { first: mskFirst }, expectedAddress: undefined }),
        derive,
      ),
    ).rejects.toThrow(/no stored account address/i)
    expect(derive).not.toHaveBeenCalled()
  })

  it("webauthn: requires an address match even when only ONE slot came back (not count-based)", async () => {
    const derive = vi.fn(async () => "0xnope")
    await expect(
      selectRecoveredMsk(
        result({ candidates: { first: mskFirst }, expectedAddress: "0xacct" }),
        derive,
      ),
    ).rejects.toThrow(/does not match the stored account address/i)
  })

  it("address comparison is canonical / case-insensitive", async () => {
    const derive = vi.fn(async () => "0xABCDEF")
    const chosen = await selectRecoveredMsk(
      result({ candidates: { first: mskFirst }, expectedAddress: "0xabcdef" }),
      derive,
    )
    expect(chosen).toBe(mskFirst)
  })

  it("security-key no-anchor: commits the preferred-slot candidate WITHOUT an address when no record exists", async () => {
    // A hardware key has a single deterministic slot, so "open the wallet this
    // key roots" is safe — no wrong-slot ambiguity. (The orchestrator guards
    // this against overwriting an existing wallet.)
    const derive = vi.fn()
    const chosen = await selectRecoveredMsk(
      result({
        authenticatorType: "security-key",
        candidates: { first: mskFirst },
        expectedAddress: undefined,
      }),
      derive,
    )
    expect(chosen).toBe(mskFirst)
    expect(derive).not.toHaveBeenCalled()
  })

  it("security-key WITH an address still requires the match (mandatory when anchored)", async () => {
    const derive = vi.fn(async () => "0xnope")
    await expect(
      selectRecoveredMsk(
        result({
          authenticatorType: "security-key",
          candidates: { first: mskFirst },
          expectedAddress: "0xacct",
        }),
        derive,
      ),
    ).rejects.toThrow(/does not match the stored account address/i)
  })
})

describe("selectRecoveredMskFrom (dual-generation restore)", () => {
  const canonical = (derive: (msk: never) => Promise<string>) =>
    ({ kind: "canonical", version: 111, derive }) as const
  const frozen = (derive: (msk: never) => Promise<string>) =>
    ({ kind: "frozen", version: 222, derive }) as const

  it("frozen deriver matches after the canonical one misses; provenance is the frozen deriver", async () => {
    const canonicalDerive = vi.fn(async () => "0xv5style")
    const frozenDerive = vi.fn(async () => "0xacct")
    const { secretKey, matched } = await selectRecoveredMskFrom(
      result({ candidates: { first: mskFirst }, expectedAddress: "0xacct" }),
      [canonical(canonicalDerive), frozen(frozenDerive)],
    )
    expect(secretKey).toBe(mskFirst)
    expect(matched.kind).toBe("frozen")
    expect(matched.version).toBe(222)
  })

  it("FAILS CLOSED with the same message when no generation matches", async () => {
    await expect(
      selectRecoveredMskFrom(
        result({ candidates: { first: mskFirst, second: mskSecond }, expectedAddress: "0xacct" }),
        [canonical(async () => "0xa"), frozen(async () => "0xb")],
      ),
    ).rejects.toThrow(/does not match the stored account address/i)
  })

  it("slot-major order: the preferred slot's frozen match wins over the other slot entirely", async () => {
    // preferred second: canonical misses, frozen matches → second+frozen, first never derived.
    const canonicalDerive = vi.fn(async () => "0xmiss")
    const frozenDerive = vi.fn(async (m: never) => (m === mskSecond ? "0xacct" : "0xmiss"))
    const { secretKey, matched } = await selectRecoveredMskFrom(
      result({
        preferredSlot: "second",
        candidates: { first: mskFirst, second: mskSecond },
        expectedAddress: "0xacct",
      }),
      [canonical(canonicalDerive), frozen(frozenDerive)],
    )
    expect(secretKey).toBe(mskSecond)
    expect(matched.kind).toBe("frozen")
    expect(canonicalDerive).toHaveBeenCalledTimes(1)
  })

  it("deriver order breaks ties within a slot: canonical wins when it matches first", async () => {
    const { matched } = await selectRecoveredMskFrom(
      result({ candidates: { first: mskFirst }, expectedAddress: "0xacct" }),
      [canonical(async () => "0xacct"), frozen(async () => "0xacct")],
    )
    expect(matched.kind).toBe("canonical")
  })

  it("test source attributes to the first (canonical) deriver without deriving", async () => {
    const canonicalDerive = vi.fn()
    const frozenDerive = vi.fn()
    const { secretKey, matched } = await selectRecoveredMskFrom(
      result({
        candidateSource: "test",
        candidates: { first: mskFirst },
        expectedAddress: undefined,
      }),
      [canonical(canonicalDerive as never), frozen(frozenDerive as never)],
    )
    expect(secretKey).toBe(mskFirst)
    expect(matched.kind).toBe("canonical")
    expect(canonicalDerive).not.toHaveBeenCalled()
    expect(frozenDerive).not.toHaveBeenCalled()
  })

  it("empty deriver list is a programmer error", async () => {
    await expect(
      selectRecoveredMskFrom(result({ candidates: { first: mskFirst } }), []),
    ).rejects.toThrow(/empty deriver list/i)
  })
})
