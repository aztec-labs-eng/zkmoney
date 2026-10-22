import { act } from "react"
import { createRoot } from "react-dom/client"
import { beforeEach, describe, expect, it, vi } from "vitest"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const h = vi.hoisted(() => ({
  sendTx: vi.fn(),
  enabled: true,
  setShortLink: vi.fn(async (_id: string, _url: string) => {}),
  announced: [] as string[],
}))
const wallet = { sendTx: h.sendTx }
const account = { getAddress: () => "0xuser" }

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: wallet }),
  useAccountContext: () => ({ obsidionAccount: account }),
  useContractServiceContext: () => ({ contractService: {} }),
  RequestStorage: { get: () => ({ setShortLink: h.setShortLink }) },
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  registerSponsorFpc: async () => ({}),
  buildClaimSponsorPayload: async () => ({}),
  claimFpcSponsoredFee: () => ({}),
  // Barretenberg's hash does not run under jsdom; the seed stands in for its secret.
  linkSecret: async (_kind: number, seed: Uint8Array) => ({ toString: () => hex(seed) }),
  shortLinksEnabled: async () => h.enabled,
  linkAnnounceInteraction: async (
    _wallet: unknown,
    _contractService: unknown,
    secret: { toString(): string },
  ) => {
    h.announced.push(secret.toString())
    return { request: async () => ({ calls: [] }) }
  },
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ fpcAddress: "0xfpc", railId: 1, policy: {} }),
  noteSubscribed: () => {},
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: () => {} }))
vi.mock("../src/features/requests/requestLinkCreation", () => ({
  requestLinkOrigin: () => "https://wallet.zk.money",
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "mainnet" }) }))

const { decodeLinkFragment } = await import("@obsidion/sdk")
const { useShortRequestLink } = await import("../src/features/requests/shortRequestLink")
const { getOperationStore } = await import("../src/features/operations/operations")
const { operationEntry } = await import("../src/features/operations/operationEntries")

/** The bell's record of the latest publish. */
const lastPublish = () =>
  getOperationStore()
    .list()
    .filter((r) => r.flow === "request-link")
    .sort((a, b) => b.startedAt - a.startedAt)[0]

const CODE = {
  requestId: "0x0a1b",
  url: "https://wallet.zk.money/pay/someone#oWFhAQ",
  amount: 0,
  expiresAt: 0,
}

/** The seed a short URL carries, as the announce sees it. */
function seedOf(url: string): string {
  return hex(decodeLinkFragment(url.slice(url.indexOf("#") + 1))!.seed)
}

async function mount() {
  let seen: ReturnType<typeof useShortRequestLink> | undefined
  const Probe = () => {
    seen = useShortRequestLink(CODE)
    return null
  }
  const root = createRoot(document.createElement("div"))
  await act(async () => root.render(<Probe />))
  return () => seen!
}

describe("useShortRequestLink", () => {
  beforeEach(() => {
    h.announced.length = 0
    h.sendTx.mockReset()
    h.enabled = true
  })

  it("shares the code's own link, and publishes nothing, on a deployment with no locator", async () => {
    h.enabled = false
    const hook = await mount()
    expect(hook().url).toBe(CODE.url)
    await act(async () => hook().publish())
    expect(h.announced).toEqual([])
    expect(h.sendTx).not.toHaveBeenCalled()
  })

  it("publishes the link it shares, once", async () => {
    h.sendTx.mockResolvedValue({})
    const hook = await mount()
    const url = hook().url!
    expect(url).toMatch(/^https:\/\/wallet\.zk\.money\/request#/)
    await act(async () => hook().publish())
    await act(async () => hook().publish())
    expect(h.announced).toEqual([seedOf(url)])
  })

  it("after a failed publish, shares a fresh link and publishes that one", async () => {
    h.sendTx.mockRejectedValueOnce(new Error("rejected")).mockResolvedValue({})
    const hook = await mount()
    const first = hook().url!
    await act(async () => hook().publish())
    const second = hook().url!
    expect(second).not.toBe(first)
    await act(async () => hook().publish())
    expect(h.announced).toEqual([seedOf(first), seedOf(second)])
  })

  it("puts the short link in the QR only once its tx landed, and the bell says so", async () => {
    let land!: () => void
    h.sendTx.mockReturnValue(new Promise((resolve) => (land = () => resolve({}))))
    const hook = await mount()
    expect(hook().status).toBe("idle")
    expect(hook().qrUrl).toBe(CODE.url)
    await act(async () => hook().publish())
    expect(hook().status).toBe("publishing")
    expect(hook().qrUrl).toBe(CODE.url)
    expect(lastPublish()).toMatchObject({ state: "local", summary: "Request for any amount" })
    await act(async () => land())
    expect(hook().status).toBe("ready")
    expect(hook().qrUrl).toBe(hook().url)
    expect(hook().qrUrl).not.toBe(CODE.url)
    expect(h.setShortLink).toHaveBeenLastCalledWith("0x0a1b", hook().url)
    expect(operationEntry(lastPublish())).toMatchObject({
      title: "Request link ready",
      description: "Request for any amount",
      severity: "success",
      target: { type: "request.share", requestId: "0x0a1b" },
    })
  })

  it("a failed publish keeps the code's link in the QR, and the bell reports it", async () => {
    h.sendTx.mockRejectedValue(new Error("rejected"))
    const hook = await mount()
    await act(async () => hook().publish())
    expect(hook().status).toBe("failed")
    expect(hook().qrUrl).toBe(CODE.url)
    expect(operationEntry(lastPublish())).toMatchObject({
      title: "Request link not published",
      description: "Request for any amount. It didn't go through. Share again for a new link.",
      severity: "error",
      target: { type: "request.share", requestId: "0x0a1b" },
    })
  })
})
