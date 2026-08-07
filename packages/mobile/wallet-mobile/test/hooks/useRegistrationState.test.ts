// @vitest-environment jsdom
/**
 * The badge projection the home top bar and profile render. Covers the boot window (no store
 * yet), each phase's UI state, the failed-record fallback once the open record closes, and the
 * live re-projection on a store write.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"

vi.mock("@obsidion/front-core", async () => await import("../shims/frontCoreRegistration"))

const { ESCALATION_MAX_RETRIES } = await import("@obsidion/front-core")

import { useRegistrationState } from "../../src/hooks/useRegistrationState"
import {
  freshPendingRegistrationStore,
  registrationFallback,
  resetPendingRegistrationStore,
  REG_ACCOUNT,
} from "../helpers/pendingRegistration"

beforeEach(() => {
  resetPendingRegistrationStore()
})

afterEach(() => {
  resetPendingRegistrationStore()
})

describe("useRegistrationState", () => {
  it("stays none while the store is unregistered", () => {
    const { result } = renderHook(() => useRegistrationState())
    expect(result.current).toEqual({ state: "none", record: null })
  })

  it("projects an open record as pending", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback())

    const { result } = renderHook(() => useRegistrationState())
    expect(result.current.state).toBe("pending")
    expect(result.current.record?.tag).toBe("alice")
  })

  it("projects a budget-exhausted record as escalated", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback({ retries: ESCALATION_MAX_RETRIES }))

    const { result } = renderHook(() => useRegistrationState())
    expect(result.current.state).toBe("escalated")
  })

  it("keeps surfacing a lost race after the record closes", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback())
    await store.close(REG_ACCOUNT, "failed_taken")

    const { result } = renderHook(() => useRegistrationState())
    expect(result.current.state).toBe("failed")
    expect(result.current.record?.phase).toBe("failed_taken")
  })

  it("clears once the registration confirms", async () => {
    const store = freshPendingRegistrationStore()
    await store.upsert(REG_ACCOUNT, {}, registrationFallback())
    const { result } = renderHook(() => useRegistrationState())
    expect(result.current.state).toBe("pending")

    await act(async () => {
      await store.close(REG_ACCOUNT, "confirmed")
    })
    expect(result.current).toEqual({ state: "none", record: null })
  })

  it("re-projects when a record appears after mount", async () => {
    const store = freshPendingRegistrationStore()
    const { result } = renderHook(() => useRegistrationState())
    expect(result.current.state).toBe("none")

    await act(async () => {
      await store.upsert(REG_ACCOUNT, {}, registrationFallback())
    })
    expect(result.current.state).toBe("pending")
  })
})
