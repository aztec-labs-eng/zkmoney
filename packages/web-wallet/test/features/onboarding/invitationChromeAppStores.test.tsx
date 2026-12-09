/** The invitation frame offers the app's store badges only to a browser with no account signed in. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { memoryStore } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const RP = "zk.money"
const ADDRESS = `0x${"ab".repeat(32)}`
const h = vi.hoisted(() => ({ session: null as unknown }))

vi.mock("../../../src/session/session", () => ({ useOpenSession: () => h.session }))
vi.mock("../../../src/ui/parts/BrandLockup", () => ({ BrandLockup: () => null }))
vi.mock("../../../src/ui/shell/PxeBoot/PxeBoot", () => ({
  usePxeBoot: () => ({ bootStatus: "ready" }),
}))

const { InvitationChrome } = await import("../../../src/ui/onboarding/InvitationChrome")

/** A browser whose passkey opens `ADDRESS`'s wallet. */
const OPENING_MAP = JSON.stringify({
  version: 1,
  entries: {
    root: {
      rpId: RP,
      createdAt: 1,
      l2Address: ADDRESS,
      credentialId: "root",
      pubkey: "01",
      isMskRoot: true,
    },
  },
})

const session = (passkeyMap: string | null, identity: { value: unknown; loaded: boolean }) => ({
  identity: memoryStore({ ...identity, failed: false }),
  device: memoryStore({ passkeyMap }),
  page: { config: { rpId: RP } },
})

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const mount = () =>
  act(async () =>
    root.render(
      <InvitationChrome
        page={{ config: { endpoints: {} }, endpointHolds: memoryStore(0) } as never}
      >
        content
      </InvitationChrome>,
    ),
  )
const storeLinks = () =>
  [...container.querySelectorAll<HTMLAnchorElement>('[data-testid="app-store-links"] a')].map(
    (a) => [a.href, a.target, a.querySelector("img")?.alt],
  )

describe("InvitationChrome store badges", () => {
  it("links both stores in a new tab when no passkey on this browser opens a wallet", async () => {
    h.session = session(null, { value: null, loaded: true })
    await mount()
    expect(storeLinks()).toEqual([
      ["https://apps.apple.com/app/id6838345195", "_blank", "Download on the App Store"],
      [
        "https://play.google.com/store/apps/details?id=money.zk.mobile",
        "_blank",
        "Get it on Google Play",
      ],
    ])
  })

  it.each([
    [
      "an account is signed in",
      session(OPENING_MAP, { value: { address: ADDRESS }, loaded: true }),
    ],
    [
      "the signed-in identity is still loading",
      session(OPENING_MAP, { value: null, loaded: false }),
    ],
    ["no session is open yet", null],
  ])("shows none while %s", async (_, open) => {
    h.session = open
    await mount()
    expect(storeLinks()).toEqual([])
  })
})
