/** Guards: on a computer that reaches no phone, the phone option opens a link there, never a prompt. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import type { PhoneLinkTarget } from "../../../src/features/identity/PhoneLink/phoneLinkFor"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test")

const { PhoneSteps } = await import("../../../src/features/identity/PhoneSteps")
const { phoneLinkFor } = await import("../../../src/features/identity/PhoneLink/phoneLinkFor")
const { tabStash } = await import("../../../src/platform/storage/tabStash")
const { stashClaimLink } = await import("@obsidion/front-core")
const { CONNECT_STASH_KEY } = await import("@obsidion/wallet-features/connectStash")
const { openTestSession } = await import("../../support/session")
const { closeSession } = await import("../../../src/session/session")

/** Firefox on Linux reports no hybrid transport, so it never reaches a phone. */
const LINUX_FIREFOX_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:139.0) Gecko/20100101 Firefox/139.0"

let container: HTMLDivElement
let root: Root
let fetchSpy: MockInstance<typeof fetch>
afterEach(() => sessionStorage.clear())

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const tap = (id: string) => act(async () => byTestId(id)!.click())
const shownUrl = () => new URL(byTestId("phone-link-url")!.textContent!)
/** The hand-off's events the page posted, in order. */
const handoffPosts = () =>
  fetchSpy.mock.calls
    .map(([, init]) => JSON.parse(init?.body as string))
    .filter((body) => String(body.event).startsWith("onboarding_phone_handoff_"))
    .map((body) => [body.event, body.props])

async function sheet(phoneLink?: PhoneLinkTarget) {
  const onChoose = vi.fn()
  await act(async () =>
    root.render(<PhoneSteps reach="no-hybrid" phoneLink={phoneLink} onChoose={onChoose} />),
  )
  return onChoose
}

describe("phoneLinkFor", () => {
  it("sends the paylink this tab holds, else the home page with the visit's invite", () => {
    const home = phoneLinkFor({ tab: tabStash, invite: "abcd1234", grant: false })!
    expect(new URL(home.url).pathname).toBe("/")
    expect(new URL(home.url).searchParams.get("invite")).toBe("abcd1234")
    expect(home.keeps).toBe("invite")
    expect(phoneLinkFor({ tab: tabStash, grant: false })?.keeps).toBeUndefined()

    stashClaimLink(tabStash, "frag123")
    const paylink = new URL(phoneLinkFor({ tab: tabStash, invite: "abcd1234", grant: false })!.url)
    expect(paylink.pathname).toBe("/link")
    expect(paylink.hash).toBe("#frag123")
    expect(paylink.searchParams.has("invite")).toBe(false)
  })

  it("offers none where the tab holds a free tag's grant or a connect request", () => {
    expect(phoneLinkFor({ tab: tabStash, grant: true })).toBeUndefined()
    tabStash.set(CONNECT_STASH_KEY, JSON.stringify({ hash: "#packet" }))
    expect(phoneLinkFor({ tab: tabStash, grant: false })).toBeUndefined()
  })
})

describe("PhoneSteps where this computer reaches no phone", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(LINUX_FIREFOX_UA)
    fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
    openTestSession()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    closeSession()
    vi.restoreAllMocks()
  })

  it("opens on the phone, whose Continue shows the link with the invite and starts no prompt", async () => {
    const onChoose = await sheet(phoneLinkFor({ tab: tabStash, invite: "abcd1234", grant: false }))
    expect(byTestId("phone-steps")?.dataset.choice).toBe("phone")
    await tap("phone-steps-continue")
    expect(onChoose).not.toHaveBeenCalled()
    expect(shownUrl().origin).toBe(window.location.origin)
    expect(shownUrl().searchParams.get("invite")).toBe("abcd1234")
    expect(byTestId("phone-link-keeps")).not.toBeNull()
    expect(document.activeElement).toBe(byTestId("phone-link-copy"))
  })

  it("hands a paylink's sign-up to the phone with the paylink itself", async () => {
    stashClaimLink(tabStash, "frag123")
    const onChoose = await sheet(phoneLinkFor({ tab: tabStash, grant: false }))
    await tap("phone-steps-continue")
    expect(onChoose).not.toHaveBeenCalled()
    expect(shownUrl().pathname).toBe("/link")
    expect(shownUrl().hash).toBe("#frag123")
    expect(byTestId("phone-link-keeps")).not.toBeNull()
  })

  it("goes back from the link to the options, counting the code shown and each tap without the link", async () => {
    const onChoose = await sheet(phoneLinkFor({ tab: tabStash, grant: false }))
    await tap("phone-steps-continue")
    expect(byTestId("phone-link-keeps")).toBeNull()
    await tap("phone-link-copy")
    await tap("phone-link-back")
    expect(byTestId("phone-link")).toBeNull()
    expect(byTestId("phone-steps")?.dataset.choice).toBe("phone")
    expect(document.activeElement).toBe(byTestId("phone-steps-choice"))
    expect(onChoose).not.toHaveBeenCalled()
    expect(handoffPosts()).toEqual([
      ["onboarding_phone_handoff_shown", { os: "linux" }],
      ["onboarding_phone_handoff_exit", { os: "linux", control: "copy_link" }],
      ["onboarding_phone_handoff_exit", { os: "linux", control: "back" }],
    ])
  })

  it("offers no phone where the sheet can't hand the sign-up over, and Continue starts the key", async () => {
    const onChoose = await sheet()
    expect(byTestId("phone-steps")?.dataset.choice).toBe("key")
    await tap("phone-steps-continue")
    expect(byTestId("phone-link")).toBeNull()
    expect(onChoose.mock.calls[0]?.[0]).toBe("key")
    expect(handoffPosts()).toEqual([])
  })
})
