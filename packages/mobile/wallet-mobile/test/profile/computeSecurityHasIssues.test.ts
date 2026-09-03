import { describe, expect, it, vi } from "vitest"

vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "0.0.0" } } }))
vi.mock("@obsidion/front-core", () => ({ useAccountContext: () => ({}) }))
vi.mock("../../src/config", () => ({
  DEMO_SECURITY_LEVEL_DEFAULT: null,
  PROFILE_REFERRAL: { enabled: false, amountLabel: "", perInviteLabel: "" },
}))

import { computeSecurityHasIssues } from "../../src/profile/useUserProfile"
import type { SecurityItemStatus, UserProfileSettings } from "../../src/profile/types"

const ok: SecurityItemStatus = { backed: true, needsAttention: false }
const attention: SecurityItemStatus = { backed: false, needsAttention: true }

function settings(security: Partial<UserProfileSettings["security"]>): UserProfileSettings {
  return {
    security: {
      level: "high",
      passkey: ok,
      email: ok,
      biometrics: ok,
      secretKeyBackup: ok,
      ...security,
    },
  } as unknown as UserProfileSettings
}

describe("computeSecurityHasIssues", () => {
  it("reports no issue when every remaining signal is satisfied", () => {
    expect(computeSecurityHasIssues(settings({}))).toBe(false)
  })

  it.each(["passkey", "email", "biometrics", "secretKeyBackup"] as const)(
    "reports an issue when %s needs attention",
    (key) => {
      expect(computeSecurityHasIssues(settings({ [key]: attention }))).toBe(true)
    },
  )
})
