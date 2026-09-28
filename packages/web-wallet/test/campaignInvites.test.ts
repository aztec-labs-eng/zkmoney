import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import { recoverMessageAddress } from "viem"
import { CAMPAIGN_ADMISSION_PREIMAGE_PREFIX } from "@obsidion/core/constants"

const bootstrap = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
)
const getConfig = vi.fn()
vi.mock("../src/config/env", () => ({ getConfig }))
const getSecretKey = vi.fn()
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey }),
}))
vi.mock("@obsidion/front-core", () => ({ deriveBootstrapKey: () => bootstrap }))
// The real module drags the registration store in; the preimage is the one the campaign checks.
const admissionVerifyPreimage = (address: string, timestamp: number) =>
  `${CAMPAIGN_ADMISSION_PREIMAGE_PREFIX}${address.toLowerCase()}:${timestamp}`
vi.mock("../src/features/identity/admission", () => ({ admissionVerifyPreimage }))

const { fetchInviteLinks, resetInviteLinks, campaignSharePostText } = await import(
  "../src/features/identity/campaignInvites"
)

const LINKS = [
  { sourceType: "general-invite", url: "https://invite.zk.money/k7mv2xq", tagUrl: null },
]

describe("fetchInviteLinks", () => {
  beforeEach(() => {
    resetInviteLinks()
    getConfig.mockReturnValue({ campaignUrl: "https://launch.test.invalid/", admissionGate: true })
    getSecretKey.mockResolvedValue("msk")
  })
  afterEach(() => vi.unstubAllGlobals())

  it("posts a bootstrap-key signature to the campaign and caches the answer", async () => {
    const fetchMock = vi.fn(async () => Response.json({ links: LINKS }))
    vi.stubGlobal("fetch", fetchMock)

    expect(await fetchInviteLinks()).toEqual(LINKS)
    expect(await fetchInviteLinks()).toEqual(LINKS)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("https://launch.test.invalid/api/invites/verify")
    const body = JSON.parse(init.body as string) as {
      address: string
      timestamp: number
      signature: `0x${string}`
    }
    expect(body.address).toBe(bootstrap.address)
    expect(
      await recoverMessageAddress({
        message: admissionVerifyPreimage(body.address, body.timestamp),
        signature: body.signature,
      }),
    ).toBe(bootstrap.address)
  })

  it("settles on no links for a key the campaign never saw, and retries a transport failure", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 404 }))
    vi.stubGlobal("fetch", fetchMock)
    expect(await fetchInviteLinks()).toEqual([])
    expect(await fetchInviteLinks()).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(1)

    resetInviteLinks()
    const failing = vi.fn(async () => new Response(null, { status: 500 }))
    vi.stubGlobal("fetch", failing)
    expect(await fetchInviteLinks()).toBeNull()
    expect(await fetchInviteLinks()).toBeNull()
    expect(failing).toHaveBeenCalledTimes(2)
  })

  it("asks nothing without a campaign or while locked", async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    getConfig.mockReturnValue({ campaignUrl: "", admissionGate: false })
    expect(await fetchInviteLinks()).toBeNull()
    getConfig.mockReturnValue({ campaignUrl: "https://launch.test.invalid", admissionGate: true })
    getSecretKey.mockResolvedValue(undefined)
    expect(await fetchInviteLinks()).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("prefills the campaign's X post with the bare link", () => {
    expect(campaignSharePostText("https://invite.zk.money/@goose")).toMatch(
      /^No one should see .*\n\nReserve your tag here: invite\.zk\.money\/@goose$/s,
    )
  })
})
