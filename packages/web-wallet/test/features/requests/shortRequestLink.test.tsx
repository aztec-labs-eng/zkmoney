/** The hook's no-double-send guard: one announce per request, across remounts and racing taps. */
import { act } from "react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { memoryStore, type QueryState } from "@obsidion/front-core"
import { decodeLinkFragment, randomLinkKey, type LinkKey } from "@obsidion/sdk"
import { requestLinkOrigin } from "@obsidion/wallet-features/flows/requests/requestLinkCreation"
import { shortLinks, type LinkKeys } from "@obsidion/wallet-features/flows/requests/shortLinks"
import { useShortRequestLink } from "@obsidion/wallet-features/flows/requests/useShortRequestLink"
import { useSession } from "../../../src/session/session"
import { closeTestSession, pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

const CODE = {
  requestId: "0x0a1b",
  url: "https://wallet.zk.money/pay/someone#oWFhAQ",
  amountAtomic: "0",
  tokenDecimals: 18,
}

/** The seed a short URL carries, as the announce sees it. */
const seedOf = (url: string) => decodeLinkFragment(url.slice(url.indexOf("#") + 1))!.seed

const announced: LinkKey[] = []
let land = (): void => undefined

/** The session's short links, over an announce the case lands. */
const part = () =>
  shortLinks({
    keys: memoryStore<QueryState<LinkKeys>>({
      status: "ready",
      value: { free: [{ index: 0, key: randomLinkKey() }], taken: new Map() },
      refreshing: false,
    }).readonly,
    take: async () => undefined,
    opens: async () => undefined,
    announce: (_requestId, key) => {
      announced.push(key)
      return new Promise<void>((resolve) => (land = resolve))
    },
    save: async () => undefined,
  })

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
    announced.length = 0
    const session = openTestSession({ wallet: {}, account: {}, contractService: {} })
    Object.defineProperty(session, "shortLinks", { value: part() })
    // Request links open on the production wallet's origin, as a deploy there mints them.
    session.page.platform.links.requestOrigin = (network) =>
      requestLinkOrigin("https://wallet.zk.money", network)
  })
  afterEach(async () => {
    await act(async () => roots.splice(0).forEach((root) => root.unmount()))
    closeTestSession()
  })

  it("publishes the link it shares, once", async () => {
    const hook = await mount()
    const url = hook().url!
    expect(url).toMatch(/^https:\/\/wallet\.zk\.money\/request#/)
    await act(async () => hook().publish())
    await act(async () => land())
    await act(async () => hook().publish())
    expect(announced.map((key) => key.seed)).toEqual([seedOf(url)])
  })

  it("a tap on a remounted or second sheet joins the publish in flight", async () => {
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
    expect(announced.map((key) => key.seed)).toEqual([seedOf(url)])
    expect(again().status).toBe("ready")
    expect(beside().status).toBe("ready")
  })
})
