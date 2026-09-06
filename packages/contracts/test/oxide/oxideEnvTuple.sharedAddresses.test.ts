/**
 * extractOxideEnvTuple — coverage for the schema-v2 `shared` account-abstraction
 * + ENS block (registry / accountFactory / paymaster / entryPoint / ensDomain).
 *
 * Kept separate from oxideEnvRegistryClient.test.ts (which owns the canonical
 * fixtures/manifest.json read cross-suite): these cases use inline manifests so
 * the shared fixture stays untouched. dev-shaped → all five present;
 * staging-shaped → all five undefined; malformed → dropped, no throw.
 */

import { describe, it, expect } from "vitest"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

const VALID_CURRENT = {
  version: "v4",
  gitSha: "5ddc96541fcae55470ff7f5529b6bc2c7e219904",
  timestamp: "2026-06-30T14:36:14.825Z",
  portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
  l2Token: "0x095dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
  enclaveUrl: "http://54.144.26.3:8080/rpc",
  rollupVersion: "4127419662",
}

/** The live `dev.json` `shared` block (subset), the first consumer of these fields. */
const SHARED_AA = {
  token: "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e",
  registry: "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2",
  accountFactory: "0xb22f566d8dc7b00d26fe4269e671a4afddce4999",
  paymaster: "0x4c0dbf07e878743aa46fbdeba20a967fe0fa0076",
  entryPoint: "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
  ensDomain: "oxidestaging.eth",
}

const manifest = (shared: Record<string, unknown>) => ({
  schemaVersion: "2",
  shared,
  versions: { v4: { current: VALID_CURRENT } },
})

describe("extractOxideEnvTuple — shared AA/ENS block", () => {
  it("parses all five shared account-abstraction + ENS fields (dev-shaped)", () => {
    const { tuple } = extractOxideEnvTuple(manifest(SHARED_AA), "v4")
    expect(tuple.registry).toBe(SHARED_AA.registry)
    expect(tuple.accountFactory).toBe(SHARED_AA.accountFactory)
    expect(tuple.paymaster).toBe(SHARED_AA.paymaster)
    expect(tuple.entryPoint).toBe(SHARED_AA.entryPoint)
    expect(tuple.ensDomain).toBe(SHARED_AA.ensDomain)
  })

  it("leaves the five fields undefined when the shared block omits them (staging-shaped)", () => {
    const { tuple } = extractOxideEnvTuple(manifest({ token: SHARED_AA.token }), "v4")
    expect(tuple.registry).toBeUndefined()
    expect(tuple.accountFactory).toBeUndefined()
    expect(tuple.paymaster).toBeUndefined()
    expect(tuple.entryPoint).toBeUndefined()
    expect(tuple.ensDomain).toBeUndefined()
    // existing fields unaffected by the additive parse
    expect(tuple.portal).toBe(VALID_CURRENT.portal)
    expect(tuple.token).toBe(SHARED_AA.token)
  })

  // The deploy refuses to bind a ClaimFPC whose registration rail has no sender to accept, so an
  // unread namePortal is not a missing convenience — it blocks every deploy against the manifest.
  it("reads the namePortal the registration rail pins as its only accepted L1 sender", () => {
    const namePortal = "0x1f0e5b3a9c6d47e2b8a10f3c5d7e9b2a4c6f8013"
    expect(
      extractOxideEnvTuple(manifest({ ...SHARED_AA, namePortal }), "v4").tuple.namePortal,
    ).toBe(namePortal)
    expect(
      extractOxideEnvTuple(
        { schemaVersion: "2", shared: SHARED_AA, versions: { v4: { current: { ...VALID_CURRENT, namePortal } } } },
        "v4",
      ).tuple.namePortal,
    ).toBe(namePortal)
    expect(extractOxideEnvTuple(manifest(SHARED_AA), "v4").tuple.namePortal).toBeUndefined()
  })

  it("drops a malformed (non-string) shared.registry without throwing", () => {
    const { tuple } = extractOxideEnvTuple(
      manifest({ token: SHARED_AA.token, registry: 12345 }),
      "v4",
    )
    expect(tuple.registry).toBeUndefined()
  })
})
