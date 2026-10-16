import { beforeEach, describe, expect, it, vi } from "vitest"
import { UnknownRailError } from "@obsidion/sdk"

const mocks = vi.hoisted(() => ({
  rail: vi.fn(),
  secret: vi.fn(),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: vi.fn(() => ({})),
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({}),
  claimSponsorRail: mocks.rail,
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: mocks.secret }),
}))
vi.mock("../src/features/operations/operations", () => ({
  runOperation: (_input: unknown, run: (op: { operationId: string }) => unknown) =>
    run({ operationId: "create" }),
  isFlowCancelled: () => false,
}))

const { createSponsoredLink, VoucherReadError } = await import(
  "../src/features/paylink/sponsoredPaylink"
)
const stoppedBeforeSigning = new Error("test stops before signing")

describe("creating a link with a requested claim voucher", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.secret.mockRejectedValue(stoppedBeforeSigning)
  })

  it("stops on an unreadable voucher rail instead of silently creating an unvouchered link", async () => {
    const unavailable = new Error("RPC unavailable")
    mocks.rail.mockRejectedValue(unavailable)
    const error = await createSponsoredLink({} as never, "5", undefined, { voucher: true }).catch(
      (error) => error,
    )
    expect(error).toBeInstanceOf(VoucherReadError)
    expect(error.cause).toBe(unavailable)
    expect(mocks.secret).not.toHaveBeenCalled()
  })

  it("falls back when the deployment explicitly has no voucher rail", async () => {
    mocks.rail.mockRejectedValue(new UnknownRailError("voucher", ["registered"]))
    await expect(createSponsoredLink({} as never, "5", undefined, { voucher: true })).rejects.toBe(
      stoppedBeforeSigning,
    )
    expect(mocks.secret).toHaveBeenCalledOnce()
  })
})
