/** The phone hand-off card on a re-opened sign-up sheet: where it leads, its link, focus and exits. */
import { act } from "react"
import type { PhoneReach } from "@obsidion/passkey-web"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PhoneSteps } from "../../../src/features/identity/PhoneSteps"
import { captureInboundInvite } from "../../../src/features/invite/inboundInvite"
import { attribution } from "../../../src/lib/trafficSource"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.hoisted(() => vi.stubEnv("VITE_ZKMONEY_API_URL", "https://api.test"))

const LINUX_FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:160.0) Gecko/20100101 Firefox/160.0"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(LINUX_FIREFOX)
  openTestSession()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  closeSession()
  localStorage.removeItem("webwallet.inbound-invite")
  vi.restoreAllMocks()
})

const sheet = (phoneHandoff: boolean, reach: PhoneReach = "no-hybrid") =>
  act(async () =>
    root.render(
      <PhoneSteps
        reach={reach}
        reopened="unfinished"
        phoneHandoff={phoneHandoff}
        onChoose={vi.fn()}
      />,
    ),
  )
const find = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)

describe("the phone hand-off card", () => {
  it("leads a sheet a closed prompt re-opened on a Linux laptop, unless the sign-up leaves it out", async () => {
    await sheet(true)
    expect(find("phone-handoff")).not.toBeNull()
    await sheet(false)
    expect(find("phone-handoff")).toBeNull()
  })

  it("shows a link that carries the visit's invite, and moves focus to Copy link", async () => {
    captureInboundInvite(`${window.location.origin}/?invite=abcd1234`)
    await sheet(true)
    await act(async () => find("phone-handoff-show")!.click())
    expect(document.activeElement).toBe(find("phone-handoff-copy"))
    const url = find("phone-handoff-url")!.textContent!
    expect(new URL(url).searchParams.get("invite")).toBe("abcd1234")
    expect(attribution(url, "").channel).toBe("phone_link")
  })

  it.each([
    ["no-hybrid", "security_key"],
    ["unknown", "try_again"],
  ] as const)(
    "counts each exit by its control where this computer's reach is %s",
    async (reach, onward) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true } as Response)
      const exits = () =>
        fetchSpy.mock.calls
          .map(
            ([, init]) =>
              JSON.parse(init?.body as string) as { event: string; props: { control: string } },
          )
          .filter((body) => body.event === "onboarding_phone_handoff_exit")
          .map((body) => body.props.control)
      await sheet(true, reach)
      await act(async () => find("phone-handoff-show")!.click())
      await act(async () => find("phone-handoff-copy")!.click())
      await act(async () => find("phone-steps-continue")!.click())
      expect(exits()).toEqual(["phone_link", "copy_link", onward])
      await sheet(false, reach)
      await act(async () => find("phone-steps-continue")!.click())
      expect(exits()).toHaveLength(3)
    },
  )
})
