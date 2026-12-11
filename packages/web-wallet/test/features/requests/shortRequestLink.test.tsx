/** The hook's no-double-send guard: one announce per request, across remounts and racing taps. */
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { closeTestSession, pageRoot } from "../../support/page"

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")
const h = vi.hoisted(() => ({
  sendTx: vi.fn(),
  enabled: true,
  announced: [] as string[],
}))
const wallet = { sendTx: h.sendTx }
const account = { getAddress: () => AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`) }

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  buildClaimSponsorPayload: async () => ({}),
  claimFpcSponsoredFee: () => ({}),
  shortLinksEnabled: async () => h.enabled,
  linkAnnounceInteractions: async (
    _wallet: unknown,
    _contractService: unknown,
    _kind: number,
    key: { seed: Uint8Array },
    payloads: readonly Uint8Array[],
  ) => {
    h.announced.push(hex(key.seed))
    return payloads.map(() => ({ request: async () => ({ calls: [] }) }))
  },
}))

const { decodeLinkFragment } = await import("@obsidion/sdk")
const { requestLinkOrigin } = await import(
  "@obsidion/wallet-features/flows/requests/requestLinkCreation"
)
const { useShortRequestLink } = await import(
  "@obsidion/wallet-features/flows/requests/useShortRequestLink"
)
const { sessionShortLinks } = await import("@obsidion/wallet-features/flows/requests/shortLinks")
const { useSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")

let CODE = {
  requestId: "0x0a1b",
  url: "https://wallet.zk.money/pay/someone#oWFhAQ",
  amountAtomic: "0",
  tokenDecimals: 18,
  expiresAt: 0,
}
let requests = 0

/** The seed a short URL carries, as the announce sees it. */
function seedOf(url: string): string {
  return hex(decodeLinkFragment(url.slice(url.indexOf("#") + 1))!.seed)
}

/** Every mounted probe: each unmounts before its session closes. */
const roots: ReturnType<typeof pageRoot>[] = []

async function mount() {
  let seen: ReturnType<typeof useShortRequestLink> | undefined
  const Probe = () => {
    seen = useShortRequestLink(useSession(), CODE)
    return null
  }
  const root = pageRoot(document.createElement("div"))
  roots.push(root)
  await act(async () => root.render(<Probe />))
  const hook = () => seen!
  hook.unmount = () => act(async () => root.unmount())
  return hook
}

describe("useShortRequestLink", () => {
  beforeEach(() => {
    // Links are kept per request for the session, so each case shares a request of its own.
    CODE = { ...CODE, requestId: `0x0a1b${++requests}` }
    h.announced.length = 0
    h.sendTx.mockReset()
    h.enabled = true
    const session = openTestSession({
      wallet,
      account,
      contractService: {},
      sponsors: { context: async () => ({ fpcAddress: "0xfpc", railId: 1, policy: {} } as never) },
    })
    // The session builds its short links over its own services: these are swapped in after.
    Object.defineProperty(session, "shortLinks", {
      value: sessionShortLinks(session, session.requests),
    })
    const { page } = session
    // Request links open on the production wallet's origin, as a deploy there mints them.
    page.platform.links.requestOrigin = (network) =>
      requestLinkOrigin("https://wallet.zk.money", network)
  })
  afterEach(async () => {
    await act(async () => roots.splice(0).forEach((root) => root.unmount()))
    closeTestSession()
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

  it("a tap on a remounted or second sheet joins the publish in flight", async () => {
    let land!: () => void
    h.sendTx.mockReturnValue(new Promise((resolve) => (land = () => resolve({}))))
    const first = await mount()
    const url = first().url!
    await act(async () => first().publish())
    await first.unmount()
    const again = await mount()
    const beside = await mount()
    expect(again().url).toBe(url)
    expect(again().status).toBe("publishing")
    await act(async () => again().publish())
    await act(async () => beside().publish())
    await act(async () => land())
    expect(h.announced).toEqual([seedOf(url)])
    expect(h.sendTx).toHaveBeenCalledTimes(1)
    expect(again().status).toBe("ready")
    expect(beside().status).toBe("ready")
  })
})
