import { act } from "react"
import { createRoot } from "react-dom/client"
import { describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  secretKey: "sk" as string | null,
  inviteCode: vi.fn(async () => "k7q2m9x"),
  inviteStatus: vi.fn(async () => ({ pending: 1, credited: 0 })),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => h.secretKey }),
}))
vi.mock("../src/features/onboarding/oxideOnboarding", () => ({
  accountServiceFor: () => ({ inviteCode: h.inviteCode, inviteStatus: h.inviteStatus }),
}))

const { useInvite } = await import("../src/features/invite/useInvite")

async function read() {
  let seen: ReturnType<typeof useInvite> | undefined
  const Probe = () => {
    seen = useInvite()
    return null
  }
  const root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Probe />))
  root.unmount()
  return seen
}

describe("useInvite", () => {
  it("reads the code and a pending referral", async () => {
    expect(await read()).toEqual({ code: "k7q2m9x", credited: false })
  })

  it("reports a credited referral", async () => {
    h.inviteStatus.mockResolvedValueOnce({ pending: 0, credited: 1 })
    expect(await read()).toEqual({ code: "k7q2m9x", credited: true })
  })

  it("has no code while the wallet is locked", async () => {
    h.secretKey = null
    expect(await read()).toEqual({ credited: false })
    expect(h.inviteCode).toHaveBeenCalledTimes(2)
  })
})
