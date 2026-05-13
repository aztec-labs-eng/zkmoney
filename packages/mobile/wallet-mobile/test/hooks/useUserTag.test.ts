/**
 * @vitest-environment jsdom
 *
 * useUserTag — fetches the current user's Aztec tag from the ENS gateway.
 * Tests cover the happy path, null/empty account, gateway 404, and gateway
 * throw. All four branches must leave the hook in a safe "" state when the
 * resolution fails.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"

vi.mock("../../src/config", () => ({
  ENS_GATEWAY_URL: "https://gateway.example",
}))

import { useUserTag } from "../../src/hooks/useUserTag"

const L2_ADDRESS = "0x" + "ab".repeat(32)

function makeAccount(address: string | null = L2_ADDRESS) {
  return {
    getAddress: () => (address === null ? null : { toString: () => address }),
  }
}

describe("useUserTag", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it("returns the resolved tag once the gateway responds", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({ tag: "alice" }),
    } as Response)

    const { result } = renderHook(() => useUserTag(makeAccount()))

    expect(result.current).toBe("")
    await waitFor(() => expect(result.current).toBe("alice"))
    expect(fetch).toHaveBeenCalledWith(
      `https://gateway.example/resolve-owner/${encodeURIComponent(L2_ADDRESS)}`,
    )
  })

  it("returns '' and does not fetch when the account is null", () => {
    const { result } = renderHook(() => useUserTag(null))

    expect(result.current).toBe("")
    expect(fetch).not.toHaveBeenCalled()
  })

  it("returns '' when the gateway responds 404", async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      status: 404,
      json: async () => ({}),
    } as Response)

    const { result } = renderHook(() => useUserTag(makeAccount()))

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(result.current).toBe("")
  })

  it("swallows gateway throws and stays at ''", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("network down"))

    const { result } = renderHook(() => useUserTag(makeAccount()))

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(result.current).toBe("")
  })
})
