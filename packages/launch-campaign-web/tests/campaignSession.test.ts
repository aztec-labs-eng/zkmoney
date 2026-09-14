// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  discardIncompatibleCampaignSession,
  hasCurrentCampaignSession,
  rememberCampaignSession,
} from "../src/registration/campaignSession"
import { fetchSessionUser } from "../src/auth"

beforeEach(() => localStorage.clear())
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("campaign session RP", () => {
  it("does not restore the old server cookie after an RP change", async () => {
    vi.stubEnv("VITE_PASSKEY_ENVIRONMENT", "staging")
    rememberCampaignSession()
    localStorage.setItem("lcw.passkey-hint", "old hint")
    localStorage.setItem("lcw.reservation", "old reservation")
    vi.stubEnv("VITE_PASSKEY_ENVIRONMENT", "production")
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    expect(discardIncompatibleCampaignSession()).toBe(true)
    expect(localStorage.getItem("lcw.passkey-hint")).toBeNull()
    expect(localStorage.getItem("lcw.reservation")).toBeNull()
    expect(await fetchSessionUser()).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it("requires a fresh sign-in for unmarked disposable state", () => {
    expect(discardIncompatibleCampaignSession()).toBe(true)
    expect(hasCurrentCampaignSession()).toBe(false)
  })

  it("restores a session created under this RP", async () => {
    rememberCampaignSession()
    expect(discardIncompatibleCampaignSession()).toBe(false)
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ user: { handle: "alice" } }) })
    vi.stubGlobal("fetch", fetch)
    expect(await fetchSessionUser()).toMatchObject({ handle: "alice" })
    expect(fetch).toHaveBeenCalledOnce()
  })
})
