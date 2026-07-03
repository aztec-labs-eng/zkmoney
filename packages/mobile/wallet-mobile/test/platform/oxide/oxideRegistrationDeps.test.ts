import { afterEach, describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AccountStorage } from "@obsidion/front-core"

import { oxideEnvFromTuple, resolveStoredR1Key } from "../../../src/platform/oxide/oxideRegistrationDeps"

const DEV_TUPLE = {
  rollupVersion: "3",
  registry: "0x0000000000000000000000000000000000000001",
  accountFactory: "0x0000000000000000000000000000000000000002",
  entryPoint: "0x0000000000000000000000000000000000000003",
  ensDomain: "oxidestaging.eth",
} as unknown as OxideEnvTuple

const RESOLVER = "0xf902DF6c3d057230ac8c2FbD7a86aD03AFf2F871"

describe("oxideEnvFromTuple", () => {
  it("maps the a1 block (accountFactory → factory, string rollupVersion → bigint)", () => {
    const env = oxideEnvFromTuple(DEV_TUPLE, { resolver: RESOLVER, l1ChainId: 11155111 })
    expect(env).toEqual({
      registry: "0x0000000000000000000000000000000000000001",
      factory: "0x0000000000000000000000000000000000000002",
      entryPoint: "0x0000000000000000000000000000000000000003",
      ensDomain: "oxidestaging.eth",
      resolver: RESOLVER,
      rollupVersion: 3n,
      l1ChainId: 11155111,
    })
  })

  it("throws when the a1 block is absent (staging-shaped manifest)", () => {
    const staging = { ...DEV_TUPLE, accountFactory: undefined } as unknown as OxideEnvTuple
    expect(() => oxideEnvFromTuple(staging, { resolver: RESOLVER, l1ChainId: 11155111 })).toThrow(
      /a1 shared block/,
    )
  })

  it("throws on a missing or non-numeric rollupVersion instead of coercing to 0", () => {
    for (const rollupVersion of ["", "abc", undefined]) {
      const tuple = { ...DEV_TUPLE, rollupVersion } as unknown as OxideEnvTuple
      expect(() => oxideEnvFromTuple(tuple, { resolver: RESOLVER, l1ChainId: 11155111 })).toThrow(
        /rollupVersion/,
      )
    }
  })
})

describe("resolveStoredR1Key", () => {
  afterEach(() => vi.restoreAllMocks())

  const stubStorage = (data: { pubkey: string } | null) =>
    vi
      .spyOn(AccountStorage, "get")
      .mockReturnValue({ getWebAuthnDataForCurrentAccount: async () => data } as never)

  it("maps a stored passkey public key to an oxide r1 key (no ceremony)", async () => {
    stubStorage({ pubkey: `0x${"ab".repeat(32)}${"cd".repeat(32)}` })
    expect(await resolveStoredR1Key()).toEqual({
      qx: `0x${"ab".repeat(32)}`,
      qy: `0x${"cd".repeat(32)}`,
    })
  })

  it("returns undefined when no passkey is stored (k1-only onboarding)", async () => {
    stubStorage(null)
    expect(await resolveStoredR1Key()).toBeUndefined()
  })
})
