// @vitest-environment jsdom
/**
 * "Create link" is a bare native button — no disabled state — and the form stays mounted for the
 * whole uncached manifest fetch. Only a synchronous ref stops a second tap from minting a second
 * requestId and racing RequestStorage's unserialized read-modify-write, which drops a row.
 */

import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"

const mocks = vi.hoisted(() => ({
  loadManifest: vi.fn(),
  add: vi.fn(async () => undefined),
  mint: vi.fn(),
  nextId: 0,
}))

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() }, Share: { share: vi.fn() } }))

vi.mock("@aztec/aztec.js/fields", () => ({
  Fr: { random: () => ({ toString: () => `0xreq${mocks.nextId++}` }) },
}))

vi.mock("@obsidion/front-core", () => ({
  mintRequestLink: mocks.mint,
  paylinkLandingBaseUrl: () => "https://paylink.test.zk.money",
  formatExpiryDuration: () => "7 days",
  RequestLinkMintError: class RequestLinkMintError extends Error {},
  useAztecContext: () => ({ rollupAddress: "0xrollup", currentNetwork: { type: "testnet" } }),
}))

vi.mock("../../src/platform/oxide/loadOxideManifestTuple", () => ({
  loadOxideManifestTuple: mocks.loadManifest,
}))

vi.mock("../../src/utils/requestStorage", () => ({ RequestStorage: { add: mocks.add } }))

vi.mock("../../src/config", () => ({
  FORCE_TEST_EXPIRY_OPTION: false,
  PAYLINK_TEST_EXPIRY_SECONDS: 300,
}))

vi.mock("../../src/wallet/config", () => ({ TOKEN_DECIMALS: 6 }))

vi.mock("../../src/onboarding/registrationPendingCopy", () => ({
  pendingTagShareWarning: () => null,
}))

vi.mock("../../modules/secure-clipboard", () => ({
  setSecureClipboardString: vi.fn(async () => undefined),
}))

// RN bundles define it; the hook reads it for the dev-only test expiry.
;(globalThis as Record<string, unknown>).__DEV__ = false

const { useReceiveMoneyLink } = await import("../../src/hooks/useReceiveMoneyLink")

const TAP = { nativeEvent: { amount: "10", note: "", expirationDays: 7 } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.nextId = 0
  mocks.mint.mockImplementation(({ requestId }: { requestId: string }) => ({
    url: `https://paylink.test.zk.money/request#${requestId}`,
    row: { id: requestId, amount: 10 },
  }))
})

describe("useReceiveMoneyLink", () => {
  it("ignores a second tap while the first link is still being created", async () => {
    let release!: () => void
    mocks.loadManifest.mockReturnValue(
      new Promise((resolve) => (release = () => resolve({ l2Token: "0xtoken" }))),
    )
    const { result } = renderHook(() =>
      useReceiveMoneyLink({ userTag: "alice", visible: true, onClose: vi.fn() }),
    )

    let taps!: Promise<unknown>
    await act(async () => {
      taps = Promise.all([
        result.current.props.onCreateLink(TAP),
        result.current.props.onCreateLink(TAP),
      ])
    })

    expect(mocks.loadManifest).toHaveBeenCalledTimes(1)

    await act(async () => {
      release()
      await taps
    })

    expect(mocks.mint).toHaveBeenCalledTimes(1)
    expect(mocks.add).toHaveBeenCalledTimes(1)
    expect(result.current.step).toBe("result")

    // A ref left set would dead-button "Create link" for the rest of the session.
    mocks.loadManifest.mockResolvedValue({ l2Token: "0xtoken" })
    await act(async () => {
      await result.current.props.onCreateLink(TAP)
    })
    expect(mocks.mint).toHaveBeenCalledTimes(2)
  })
})
