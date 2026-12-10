/** The invitation frame offers the app's store badges only to a browser with no account signed in. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { memoryStore } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { CurrentSessionContext } from "../../../src/session/currentSession"
import { InvitationChrome } from "../../../src/ui/onboarding/InvitationChrome"

const RP = "zk.money"
const ADDRESS = `0x${"ab".repeat(32)}`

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

/** The page the frame reads: its config and a wallet that has booted. */
const page = {
  config: { rpId: RP, endpoints: {} },
  wallet: memoryStore({ status: "ready" }),
  walletWanted: memoryStore(true),
  wantWallet: () => {},
  endpointHolds: memoryStore(0),
}

/** An open session in memory: what this browser keeps of its passkeys, and the identity it read. */
const session = (passkeyMap: string | null, identity: { value: unknown; loaded: boolean }) => ({
  identity: memoryStore({ ...identity, failed: false }),
  device: memoryStore({ passkeyMap }),
  page,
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

const mount = (open: unknown) =>
  act(async () =>
    root.render(
      <CurrentSessionContext.Provider
        value={{ open: memoryStore(open) as never, served: undefined }}
      >
        <InvitationChrome page={page as never}>content</InvitationChrome>
      </CurrentSessionContext.Provider>,
    ),
  )
const storeLinks = () =>
  [...container.querySelectorAll<HTMLAnchorElement>('[data-testid="app-store-links"] a')].map(
    (a) => [a.href, a.target, a.querySelector("img")?.alt],
  )

describe("InvitationChrome store badges", () => {
  it("links both stores in a new tab when no passkey on this browser opens a wallet", async () => {
    await mount(session(null, { value: null, loaded: true }))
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
    await mount(open)
    expect(storeLinks()).toEqual([])
  })
})
