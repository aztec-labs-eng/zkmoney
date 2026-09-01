/**
 * extractOxideEnvHistory — the retired deployments of a version stream
 * (`versions.<v>.history[]`). Inline manifests mirroring the live staging.json shape (one v5
 * history entry); the shared fixture stays untouched.
 */

import { describe, it, expect } from "vitest"
import { extractOxideEnvHistory, extractOxideEnvTuple } from "@obsidion/core/oxide"

const CURRENT = {
  version: "v5",
  gitSha: "f5ddda36dbad5873309ed25e43e486c4999037c6",
  timestamp: "2026-08-14T10:53:38.536Z",
  portal: "0x11bC0be27f169651D0e0D8D1aa4fBC6d2E3b6cB5",
  pool: "0x595d9136F7e2A4F0eaAe5dFBB5bC090858F459b5",
  l2Token: "0x250e194fe8cb61c520f021195cfe2bc4d52bfe78130050d9c70d3ea3fa6fd50c",
  enclaveUrl: "http://tee.example.test/rpc",
  rollupVersion: "1821665230",
}

const HISTORIC = {
  version: "v5",
  gitSha: "f5ddda36dbad5873309ed25e43e486c4999037c6",
  timestamp: "2026-08-14T09:28:27.461Z",
  portal: "0x8faD65E95547A52720470Fc5dA66B0C7881b7e7c",
  pool: "0x2bf871cBBc11C058894567cFa12B2952a6262aaE",
  l2Token: "0x211f625d7bf8400955f6e34f0eabaf5f99c9b02a9e96c29aa69264ee4c3a5d0f",
  enclaveUrl: "http://tee.example.test/rpc",
  rollupVersion: "1821665230",
}

const SHARED = { token: "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334" }

const manifest = (history?: unknown) => ({
  schemaVersion: "3",
  shared: SHARED,
  versions: { v5: { current: CURRENT, ...(history !== undefined ? { history } : {}) } },
})

describe("extractOxideEnvHistory", () => {
  it("parses a staging-shaped history entry with the same validation as current", () => {
    const historic = extractOxideEnvHistory(manifest([HISTORIC]), "v5")
    expect(historic).toHaveLength(1)
    expect(historic[0]!.portal).toBe(HISTORIC.portal)
    expect(historic[0]!.l2Token).toBe(HISTORIC.l2Token)
    expect(historic[0]!.pool).toBe(HISTORIC.pool)
    // shared ?? entry sourcing applies to history entries too
    expect(historic[0]!.token).toBe(SHARED.token)
    // and the current tuple is unaffected
    const { tuple } = extractOxideEnvTuple(manifest([HISTORIC]), "v5")
    expect(tuple.portal).toBe(CURRENT.portal)
  })

  it("returns [] when history is absent or empty", () => {
    expect(extractOxideEnvHistory(manifest(), "v5")).toEqual([])
    expect(extractOxideEnvHistory(manifest([]), "v5")).toEqual([])
  })

  it("throws on a malformed history entry — one validator, one strictness", () => {
    expect(() => extractOxideEnvHistory(manifest([{ ...HISTORIC, portal: "nope" }]), "v5")).toThrow(
      /portal/,
    )
    expect(() => extractOxideEnvHistory(manifest([null]), "v5")).toThrow(/history\[0\]/)
    expect(() => extractOxideEnvHistory(manifest("not-an-array"), "v5")).toThrow(/not an array/)
  })

  it("throws on the shared schema gates exactly like extractOxideEnvTuple", () => {
    expect(() => extractOxideEnvHistory({ schemaVersion: "9" }, "v5")).toThrow(/schemaVersion/)
    expect(() => extractOxideEnvHistory(manifest([HISTORIC]), "v9")).toThrow(/pinned version/)
  })
})
