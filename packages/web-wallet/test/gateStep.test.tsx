/** What a screen shows while its gate holds: the creation sheet, or a phone's one tap before a second prompt. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  PHONE_HELP_COPY,
  PHONE_STEPS_COPY,
  extensionLineFor,
  repeatedRefusalLineFor,
  type LaptopCreation,
  type LocalCreation,
} from "@obsidion/passkey-web"
import type { GateState, SheetVariant } from "../src/features/identity/ceremonyGate"
import { clearLocalRefusals, noteLocalRefusal } from "../src/platform/auth/localRefusals"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock("@obsidion/web-ds", () => ({
  TopNavIconButton: ({
    onClick,
    ariaLabel,
    testId,
    disabled,
  }: {
    onClick?: () => void
    ariaLabel?: string
    testId?: string
    disabled?: boolean
  }) => (
    <button
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
    ></button>
  ),
  PrimaryGradientButton: ({
    title,
    testId,
    className,
    isDisabled,
    isLoading,
    onClick,
  }: {
    title: string
    testId?: string
    className?: string
    isDisabled?: boolean
    isLoading?: boolean
    onClick?: () => void
  }) => (
    <button
      data-testid={testId}
      className={className}
      disabled={isDisabled || isLoading}
      onClick={onClick}
    >
      {title}
    </button>
  ),
  Icon: () => null,
}))

const { ApproveAgainStep, GateStep, PhoneSteps } = await import(
  "../src/features/identity/PhoneSteps"
)

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (testId: string) => act(() => byTestId(testId)!.click())

const PHONE: LaptopCreation = { local: false, chromeTip: false }
const MAC: LaptopCreation = {
  local: true,
  os: "macos",
  row: "macChrome",
  managers: ["apple", "gpm"],
  withdrawn: [],
}

/** A gate holding with `prompt`, its `proceed` a spy. */
const holding = (
  prompt: "phone-steps" | "sign-in" | "approve-again",
  over: Partial<Extract<GateState, { kind: "awaiting-action" }>> = {},
) => {
  const proceed = vi.fn()
  const state: Extract<GateState, { kind: "awaiting-action" }> = {
    kind: "awaiting-action",
    proceed,
    reach: "unknown",
    creation: PHONE,
    prompt,
    ...over,
  }
  return { state, proceed }
}

const variant = () => byTestId("phone-steps")!.dataset.variant as SheetVariant | "loading"

describe("ApproveAgainStep", () => {
  it("offers one continue and one cancel, each calling its handler", async () => {
    const onContinue = vi.fn()
    const onCancel = vi.fn()
    await act(async () =>
      root.render(<ApproveAgainStep onContinue={onContinue} onCancel={onCancel} />),
    )
    expect(container.textContent).toContain("One more approval")
    await click("approve-again-continue")
    expect(onContinue).toHaveBeenCalledTimes(1)
    await click("approve-again-cancel")
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it("shows no cancel when the screen offers none", async () => {
    await act(async () => root.render(<ApproveAgainStep onContinue={() => {}} />))
    expect(byTestId("approve-again-cancel")).toBeNull()
  })
})

describe("GateStep", () => {
  it("the tap before a second prompt: says why, and Continue proceeds with no route", async () => {
    const { state, proceed } = holding("approve-again")
    const onCancel = vi.fn()
    await act(async () =>
      root.render(<GateStep state={state} onCancel={onCancel} cancelLabel="Stop" />),
    )
    expect(byTestId("approve-again")).not.toBeNull()
    expect(byTestId("sign-in-sheet")).toBeNull()
    expect(container.textContent).toContain("approve twice")
    expect(byTestId("approve-again-cancel")!.textContent).toBe("Stop")
    await click("approve-again-continue")
    expect(proceed).toHaveBeenCalledWith()
    await click("approve-again-cancel")
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it("a sign-in shows the bare Sign in sheet, and Continue proceeds with no route", async () => {
    const { state, proceed } = holding("sign-in")
    await act(async () =>
      root.render(<GateStep state={state} onCancel={() => {}} cancelLabel="Stop" />),
    )
    expect(byTestId("sign-in-sheet")).not.toBeNull()
    expect(byTestId("phone-steps")).toBeNull()
    expect(container.textContent).toContain("Sign in")
    await click("sign-in-continue")
    expect(proceed).toHaveBeenCalledWith()
  })

  it("names the tag under the sheet's heading", async () => {
    const { state } = holding("phone-steps")
    await act(async () => root.render(<GateStep state={state} tag="level-bring" />))
    const heading = container.querySelector(".ww-phone-steps__heading")!
    expect(heading.textContent).toContain("@level-bring.zk.money")
  })

  it("a creation shows the campaign's sheet: the button opens on the phone, the link swaps to the key", async () => {
    const { state, proceed } = holding("phone-steps")
    await act(async () => root.render(<GateStep state={state} />))
    expect(byTestId("phone-steps")).not.toBeNull()
    expect(byTestId("sign-in-sheet")).toBeNull()
    const text = container.textContent!
    expect(text).toContain("Scan QR code to create the passkey on your phone")
    expect(text).not.toContain("What you should see next")
    expect(text).toContain(PHONE_STEPS_COPY.supported.label)
    // Nothing warns before the prompt: one tip, which lists what works, no gold box, no talk of
    // losing the passkey.
    const tips = container.querySelectorAll('[role="tooltip"]')
    expect(tips).toHaveLength(1)
    expect(tips[0]!.textContent).toContain("1Password")
    expect(text).not.toMatch(/lose|recovery|refused|Bitwarden|Windows Hello/i)
    expect(text).not.toContain(PHONE_STEPS_COPY.noPhone.note)
    expect(container.querySelectorAll(".ww-passkey-warn")).toHaveLength(0)
    expect(text).toContain("agree to the Terms & Conditions")
    // The blurred picture is decoration; the button over it is what names the step.
    const shot = container.querySelector(".ww-phone-steps__shot")!
    expect(shot.querySelector("img")!.alt).toBe("")
    expect(shot.contains(byTestId("phone-steps-continue"))).toBe(true)
    expect(byTestId("phone-steps-continue")!.textContent).toBe("Show QR Code")
    expect(byTestId("phone-steps-security-key")!.textContent).toBe("Use a security key")
    // Nothing in the sheet took focus on its own when it mounted.
    expect(byTestId("phone-steps")!.contains(document.activeElement)).toBe(false)
    // No local variant: this laptop was not offered its own managers.
    expect(variant()).toBe("phone")
    expect(byTestId("phone-steps-local")).toBeNull()
    expect(byTestId("phone-steps-switch-local")).toBeNull()
    expect(byTestId("phone-steps-chrome-tip")).toBeNull()
    await click("phone-steps-continue")
    expect(proceed).toHaveBeenLastCalledWith("phone", "phone")

    // The link opens no prompt: it swaps the sheet to the key variant, whose button does.
    await click("phone-steps-security-key")
    expect(proceed).toHaveBeenCalledTimes(1)
    const keyText = container.textContent!
    expect(keyText).toContain("Create account with your security key")
    expect(keyText).toContain(PHONE_STEPS_COPY.noPhone.note)
    expect(keyText).toContain(PHONE_STEPS_COPY.noPhone.models)
    expect(byTestId("phone-steps-back")!.getAttribute("aria-label")).toBe("Back")
    expect(keyText).not.toContain("Show QR Code")
    expect(keyText).not.toContain(PHONE_STEPS_COPY.supported.label)
    expect(container.querySelectorAll(".ww-passkey-warn")).toHaveLength(1)
    expect(container.querySelector(".ww-passkey-warn")!.getAttribute("role")).toBe("alert")
    expect(byTestId("phone-steps-security-key")).toBeNull()
    expect(byTestId("phone-steps-continue")!.textContent).toBe(
      "Create account with my security key",
    )
    expect(document.activeElement).toBe(byTestId("phone-steps-continue"))
    await click("phone-steps-continue")
    expect(proceed).toHaveBeenCalledTimes(2)
    // A key pick names the variant its Back returned to, so a refusal can re-open it the same way.
    expect(proceed).toHaveBeenLastCalledWith("security-key", "phone")
  })

  it("the key variant's way back restores the phone variant without a prompt", async () => {
    const { state, proceed } = holding("phone-steps")
    await act(async () => root.render(<GateStep state={state} />))
    await click("phone-steps-security-key")
    expect(byTestId("phone-steps-back")!.getAttribute("aria-label")).toBe("Back")
    await click("phone-steps-back")
    expect(proceed).not.toHaveBeenCalled()
    const text = container.textContent!
    expect(text).toContain("Show QR Code")
    expect(text).toContain(PHONE_STEPS_COPY.supported.label)
    expect(text).not.toContain(PHONE_STEPS_COPY.noPhone.note)
    expect(byTestId("phone-steps-back")).toBeNull()
    // Back returns focus to the link that opened the key variant.
    expect(document.activeElement).toBe(byTestId("phone-steps-security-key"))
  })

  it("a swap focuses the variant's primary button, not the split's control or Cancel", async () => {
    const { state } = holding("phone-steps")
    await act(async () =>
      root.render(
        <GateStep
          state={state}
          onCancel={() => {}}
          details={
            <p data-testid="split">
              You keep $18 <button type="button">Speed</button>
            </p>
          }
        />,
      ),
    )
    await click("phone-steps-security-key")
    expect(document.activeElement).toBe(byTestId("phone-steps-continue"))
    expect(document.activeElement!.textContent).toBe("Create account with my security key")
    await click("phone-steps-back")
    expect(document.activeElement).toBe(byTestId("phone-steps-security-key"))
    expect(byTestId("phone-steps-continue")!.textContent).toBe("Show QR Code")
  })

  it("a key pick on a reach the probe left unknown still opens on the key", async () => {
    const { state, proceed } = holding("phone-steps")
    await act(async () => root.render(<GateStep state={{ ...state, reach: "unknown" }} />))
    await click("phone-steps-security-key")
    await click("phone-steps-continue")
    expect(proceed).toHaveBeenCalledWith("security-key", "phone")
  })

  it("a creation links the passkeys docs from outside its button", async () => {
    const { state, proceed } = holding("phone-steps")
    await act(async () => root.render(<GateStep state={state} />))
    const link = [...container.querySelectorAll("a")].find(
      (a) => a.textContent === PHONE_STEPS_COPY.docsLink,
    )!
    expect(link.getAttribute("href")).toBe("https://docs.zk.money/docs/passkeys")
    expect(link.target).toBe("_blank")
    // Reading the docs is not a sign-up.
    expect(link.closest("button")).toBeNull()
    // jsdom cannot open a tab: stop the navigation, keep the click.
    container.addEventListener("click", (e) => e.preventDefault(), { once: true })
    await act(async () => link.click())
    expect(proceed).not.toHaveBeenCalled()
    expect(byTestId("phone-steps")).not.toBeNull()
  })

  it("a creation that can reach no phone shows the key-only sheet and opens on the key", async () => {
    const { state, proceed } = holding("phone-steps")
    await act(async () => root.render(<GateStep state={{ ...state, reach: "no-hybrid" }} />))
    const text = container.textContent!
    expect(text).toContain("Create account with your security key")
    expect(text).toContain(PHONE_STEPS_COPY.noPhone.note)
    expect(text).toContain(PHONE_STEPS_COPY.noPhone.models)
    expect(container.querySelector(".ww-phone-steps__preview")).toBeNull()
    expect(byTestId("phone-steps-security-key")).toBeNull()
    expect(byTestId("phone-steps-back")).toBeNull()
    expect(text).not.toMatch(/scan|QR|phone/i)
    expect(byTestId("phone-steps-continue")!.textContent).toBe(
      "Create account with my security key",
    )
    await click("phone-steps-continue")
    expect(proceed).toHaveBeenCalledWith("security-key", "key")
  })

  it("a creation shows the split it is given above both routes", async () => {
    const { state } = holding("phone-steps")
    await act(async () =>
      root.render(<GateStep state={state} details={<p data-testid="split">You keep $18</p>} />),
    )
    const split = byTestId("split")!
    const heading = container.querySelector(".ww-phone-steps__heading")!
    expect(split.textContent).toBe("You keep $18")
    expect(heading.compareDocumentPosition(split) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    for (const id of ["phone-steps-continue", "phone-steps-security-key"]) {
      expect(
        split.compareDocumentPosition(byTestId(id)!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy()
    }
  })

  it("a key-only creation keeps the split between its warnings and its button", async () => {
    const { state } = holding("phone-steps")
    await act(async () =>
      root.render(
        <GateStep
          state={{ ...state, reach: "no-hybrid" }}
          details={<p data-testid="split">You keep $18</p>}
        />,
      ),
    )
    const split = byTestId("split")!
    const warn = container.querySelector(".ww-passkey-warn")!
    const button = byTestId("phone-steps-continue")!
    expect(warn.compareDocumentPosition(split) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(split.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe("the creation sheet's tip", () => {
  const row = () => byTestId("phone-steps-supported")!
  const label = () => row().querySelector("button")!
  const isOpen = () => row().dataset.open === "true"
  const press = (target: Element) =>
    act(async () => {
      target.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      if (target instanceof HTMLButtonElement) target.click()
    })

  beforeEach(async () => {
    await act(async () => root.render(<GateStep state={holding("phone-steps").state} />))
  })

  it("lists the passkeys that work beside the docs link, and is the sheet's only tip", async () => {
    const tip = row().querySelector<HTMLElement>('[role="tooltip"]')!
    expect(label().textContent).toBe(PHONE_STEPS_COPY.supported.label)
    expect(label().getAttribute("aria-describedby")).toBe(tip.id)
    expect(tip.querySelector("strong")!.textContent).toBe(PHONE_STEPS_COPY.supported.title)
    expect([...tip.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      ...PHONE_STEPS_COPY.supported.providers,
    ])
    expect(tip.querySelector("p")!.textContent).toBe(PHONE_STEPS_COPY.supported.refused)
    expect(container.querySelectorAll(".ww-phone-steps__tiprow")).toHaveLength(1)
    const docs = row().closest(".ww-phone-steps__facts")!.querySelector("a")!
    expect(docs.textContent).toBe(PHONE_STEPS_COPY.docsLink)
  })

  it("stays closed until pressed, and closes on a second press", async () => {
    expect(isOpen()).toBe(false)
    expect(label().getAttribute("aria-expanded")).toBe("false")
    await press(label())
    expect(isOpen()).toBe(true)
    expect(label().getAttribute("aria-expanded")).toBe("true")
    await press(label())
    expect(isOpen()).toBe(false)
  })

  it("closes on Escape and on a press elsewhere", async () => {
    await press(label())
    await act(async () =>
      label().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(isOpen()).toBe(false)
    await press(label())
    await press(document.body)
    expect(isOpen()).toBe(false)
  })

  it("stays open for a press inside the tip", async () => {
    await press(label())
    await press(row().querySelector('[role="tooltip"]')!)
    expect(isOpen()).toBe(true)
  })
})

describe("the creation sheet's lines before the prompt", () => {
  const MAC_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
  const WINDOWS =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
  const LINUX =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
  const EXTENSION = "phone-steps-extension"
  const WINDOWS_LINE = "phone-steps-windows"
  const LINES = [EXTENSION, WINDOWS_LINE]
  const native = () => Promise.resolve.bind(Promise, null)

  /** The sheet on `userAgent`: the browser's own passkey functions, or a manager's `create`. */
  async function open(
    userAgent: string,
    extension: boolean,
    over: Parameters<typeof holding>[1] = {},
  ) {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent)
    Object.defineProperty(navigator, "credentials", {
      value: { get: native(), create: extension ? async () => null : native() },
      configurable: true,
    })
    await act(async () => root.render(<GateStep state={holding("phone-steps", over).state} />))
  }

  afterEach(() => {
    vi.restoreAllMocks()
    delete (navigator as { credentials?: unknown }).credentials
  })

  it("shows none of them on a Mac whose browser answers passkeys itself", async () => {
    await open(MAC_UA, false)
    expect(byTestId("phone-steps")).not.toBeNull()
    for (const id of LINES) expect(byTestId(id)).toBeNull()
  })

  it("says nothing about a password manager's extension on the phone variant: its answer is refused by name", async () => {
    await open(MAC_UA, true)
    for (const id of LINES) expect(byTestId(id)).toBeNull()
    expect(container.querySelectorAll('[role="tooltip"]')).toHaveLength(1)
    expect(container.textContent).not.toMatch(/pops up|this computer/i)
  })

  it("tells Windows which device to choose, once, under the QR button", async () => {
    await open(WINDOWS, false)
    const under = byTestId(WINDOWS_LINE)!
    expect(under.textContent).toBe(PHONE_HELP_COPY.windows)
    expect(under.tagName).toBe("P")
    expect(under.querySelector("button, a, [tabindex]")).toBeNull()
    const shot = container.querySelector(".ww-phone-steps__shot")!
    expect(shot.compareDocumentPosition(under) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.textContent!.split(PHONE_HELP_COPY.windows)).toHaveLength(2)
    expect(byTestId(EXTENSION)).toBeNull()
  })

  it("keeps both lines off a Linux browser that answers itself", async () => {
    await open(LINUX, false)
    for (const id of LINES) expect(byTestId(id)).toBeNull()
  })

  it("keeps the extension's line on the security-key variant, which a manager can answer too", async () => {
    await open(WINDOWS, true)
    await click("phone-steps-security-key")
    expect(byTestId(EXTENSION)!.textContent).toBe(PHONE_STEPS_COPY.extension)
    expect(byTestId(WINDOWS_LINE)).toBeNull()
  })

  it("shows neither on the security-key variant of a browser that answers itself", async () => {
    await open(WINDOWS, false)
    await click("phone-steps-security-key")
    for (const id of LINES) expect(byTestId(id)).toBeNull()
  })

  it("on this computer's variant, says what to do with an extension's pop-up", async () => {
    await open(MAC_UA, true, { reach: "ok", creation: MAC })
    expect(variant()).toBe("local")
    expect(byTestId(EXTENSION)!.textContent).toBe(PHONE_STEPS_COPY.local.extension)
  })

  it("says nothing about the extension on the phone variant even where this computer could have saved the passkey", async () => {
    await open(MAC_UA, true, { reach: "ok", creation: MAC, openOn: "phone" })
    expect(variant()).toBe("phone")
    expect(byTestId(EXTENSION)).toBeNull()
  })

  describe("on a row that admits 1Password", () => {
    const CHROME: LocalCreation = {
      local: true,
      os: "windows",
      row: "windowsChrome",
      managers: ["gpm", "1password"],
      withdrawn: [],
    }
    const EDGE: LocalCreation = {
      ...CHROME,
      row: "windowsEdgeBrave",
      managers: ["1password"],
      chromeTip: "gpm",
    }
    const REFUSED_OFTEN = "phone-steps-refused-often"
    const STEERED = "phone-steps-steered"
    const refused = (times: number) => {
      for (let i = 0; i < times; i++) noteLocalRefusal()
    }
    afterEach(() => clearLocalRefusals())

    it("says where to save when the extension pops up, and nothing where none answers", async () => {
      await open(WINDOWS, true, { reach: "ok", creation: CHROME })
      expect(variant()).toBe("local")
      expect(byTestId(EXTENSION)!.textContent).toBe(extensionLineFor(CHROME))
      expect(byTestId(REFUSED_OFTEN)).toBeNull()
      await open(WINDOWS, false, { reach: "ok", creation: CHROME })
      expect(byTestId(EXTENSION)).toBeNull()
    })

    it("after three refusals, adds which manager to pick where the row has another", async () => {
      refused(3)
      await open(WINDOWS, true, { reach: "ok", creation: CHROME })
      expect(variant()).toBe("local")
      expect(byTestId(EXTENSION)!.textContent).toBe(extensionLineFor(CHROME))
      expect(byTestId(REFUSED_OFTEN)!.textContent).toBe(repeatedRefusalLineFor(CHROME))
      expect(byTestId(STEERED)).toBeNull()
    })

    it.each([undefined, "local"] as const)(
      "after three refusals, opens a 1Password-only row on the phone, says why, and keeps the way back (asked for %s)",
      async (openOn) => {
        refused(3)
        await open(WINDOWS, true, { reach: "ok", creation: EDGE, openOn })
        expect(variant()).toBe("phone")
        expect(byTestId(STEERED)!.textContent).toBe(PHONE_STEPS_COPY.local.steered.phone)
        await click("phone-steps-switch-local")
        expect(variant()).toBe("local")
        expect(byTestId(STEERED)).toBeNull()
        expect(byTestId(REFUSED_OFTEN)).toBeNull()
      },
    )

    it.each([undefined, "local"] as const)(
      "opens on the security key where no phone can be reached, with the way back (asked for %s)",
      async (openOn) => {
        refused(3)
        await open(WINDOWS, true, { reach: "no-hybrid", creation: EDGE, openOn })
        expect(variant()).toBe("key")
        expect(byTestId(STEERED)!.textContent).toBe(PHONE_STEPS_COPY.local.steered.key)
        await click("phone-steps-back")
        expect(variant()).toBe("local")
      },
    )

    it.each(["phone", "key"] as const)(
      "a sheet asked to open on the %s gives no reason: nothing was steered",
      async (openOn) => {
        refused(3)
        await open(WINDOWS, true, { reach: "ok", creation: EDGE, openOn })
        expect(variant()).toBe(openOn)
        expect(byTestId(STEERED)).toBeNull()
      },
    )

    it("gives the reason only on the variant it opened on", async () => {
      refused(3)
      await open(WINDOWS, true, { reach: "ok", creation: EDGE })
      expect(variant()).toBe("phone")
      await click("phone-steps-security-key")
      expect(variant()).toBe("key")
      expect(byTestId(STEERED)).toBeNull()
    })

    it("leaves the sheet alone at two refusals, and on the same mount once the extension is gone", async () => {
      refused(2)
      await open(WINDOWS, true, { reach: "ok", creation: EDGE })
      expect(variant()).toBe("local")
      refused(1)
      await open(WINDOWS, false, { reach: "ok", creation: EDGE })
      expect(variant()).toBe("local")
      expect(byTestId(STEERED)).toBeNull()
      await open(WINDOWS, false, { reach: "ok", creation: CHROME })
      expect(byTestId(REFUSED_OFTEN)).toBeNull()
    })

    it.each(["ok", "no-hybrid"] as const)(
      "stays on this computer after a prompt that closed with nothing made (phone reach %s)",
      async (reach) => {
        refused(3)
        await open(WINDOWS, true, { reach, creation: EDGE, openOn: "local", unfinished: true })
        expect(variant()).toBe("local")
        expect(byTestId("phone-steps-unfinished")).not.toBeNull()
      },
    )
  })

  describe("on a row with 1Password alone", () => {
    const SAFARI_UA =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15"
    const SAFARI: LocalCreation = {
      local: true,
      os: "macos",
      row: "macSafari",
      managers: ["1password"],
      withdrawn: [],
      chromeTip: "apple",
    }
    const WINDOWS_EDGE: LocalCreation = {
      local: true,
      os: "windows",
      row: "windowsEdgeBrave",
      managers: ["1password"],
      withdrawn: [],
      chromeTip: "gpm",
    }
    const LINUX_BRAVE: LocalCreation = { ...WINDOWS_EDGE, os: "linux", row: "linuxEdgeBrave" }
    const WINDOWS_CHROME: LocalCreation = {
      local: true,
      os: "windows",
      row: "windowsChrome",
      managers: ["gpm", "1password"],
      withdrawn: [],
    }
    const LINUX_CHROME: LocalCreation = { ...WINDOWS_CHROME, os: "linux", row: "linuxChrome" }
    const MAC_CHROME: LocalCreation = { ...MAC, managers: ["apple", "gpm", "1password"] }
    const HAVE = PHONE_STEPS_COPY.local.switchToOnePassword
    const NOTE = "phone-steps-pick-manager"
    const STEERED = "phone-steps-steered"
    const refused = (times: number) => {
      for (let i = 0; i < times; i++) noteLocalRefusal()
    }
    /** A fresh mount: the sheet decides where it opens once, so a new decision needs a new mount. */
    const fresh = async (...args: Parameters<typeof open>) => {
      await act(async () => root.render(null))
      await open(...args)
    }
    afterEach(() => clearLocalRefusals())

    it("opens on the phone where no extension answers, with 1Password one tap away and back", async () => {
      await open(SAFARI_UA, false, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("phone")
      expect(byTestId("phone-steps-chrome-tip")!.textContent).toContain(
        PHONE_STEPS_COPY.chromeTip.apple,
      )
      expect(byTestId(STEERED)).toBeNull()
      expect(byTestId("phone-steps-switch-local")!.textContent).toBe(HAVE)
      await click("phone-steps-switch-local")
      expect(variant()).toBe("local")
      const note = byTestId(NOTE)!
      expect(note.textContent).toBe(PHONE_STEPS_COPY.local.pickOnePassword)
      expect(follows(note, byTestId("phone-steps-local")!)).toBe(true)
      expect(byTestId(EXTENSION)).toBeNull()
      const tips = [...container.querySelectorAll('[role="tooltip"]')].map((t) => t.textContent)
      expect(tips[0]).toContain("1Password")
      expect(tips[0]).toContain("YubiKey")
      expect(tips[0]).not.toContain("Google Password Manager")
      const phone = byTestId("phone-steps-phone")!
      expect(follows(byTestId("phone-steps-local")!, phone)).toBe(true)
      expect(follows(phone, byTestId("phone-steps-security-key")!)).toBe(true)
      // The way back to the phone, and from there the same words lead here again.
      await click("phone-steps-phone")
      expect(variant()).toBe("phone")
      expect(byTestId("phone-steps-back")!.textContent).toBe(HAVE)
      expect(byTestId("phone-steps-switch-local")).toBeNull()
      await click("phone-steps-back")
      expect(variant()).toBe("local")
      expect(document.activeElement).toBe(byTestId("phone-steps-phone"))
    })

    it("opens on this computer where an extension answers, with its line and no note", async () => {
      await open(SAFARI_UA, true, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("local")
      expect(byTestId(EXTENSION)!.textContent).toBe(extensionLineFor(SAFARI))
      expect(byTestId(NOTE)).toBeNull()
    })

    it.each([
      ["Windows Edge", WINDOWS, WINDOWS_EDGE],
      ["Linux Brave", LINUX, LINUX_BRAVE],
    ] as const)("on %s, tells a user without the extension to install it", async (_, ua, row) => {
      await open(ua, false, { reach: "ok", creation: row })
      expect(variant()).toBe("phone")
      expect(byTestId("phone-steps-chrome-tip")!.textContent).toContain(
        PHONE_STEPS_COPY.chromeTip.gpm,
      )
      expect(byTestId("phone-steps-switch-local")!.textContent).toBe(HAVE)
      await click("phone-steps-switch-local")
      expect(variant()).toBe("local")
      expect(byTestId(NOTE)!.textContent).toBe(PHONE_STEPS_COPY.local.installExtension)
      expect(byTestId(NOTE)!.textContent).not.toContain("Windows passkey window")
      await fresh(ua, true, { reach: "ok", creation: row })
      expect(variant()).toBe("local")
      expect(byTestId(NOTE)).toBeNull()
    })

    it.each([
      ["Windows Chrome", WINDOWS, WINDOWS_CHROME],
      ["Linux Chrome", LINUX, LINUX_CHROME],
    ] as const)(
      "on %s, a row with Google Password Manager beside 1Password opens here and still says so",
      async (_, ua, row) => {
        await open(ua, false, { reach: "ok", creation: row })
        expect(variant()).toBe("local")
        const note = byTestId(NOTE)!
        expect(note.textContent).toBe(PHONE_STEPS_COPY.local.installExtension)
        expect(follows(note, byTestId("phone-steps-local")!)).toBe(true)
        expect(byTestId(EXTENSION)).toBeNull()
        expect(byTestId("phone-steps-phone")!.textContent).toBe("Use my phone")
        await fresh(ua, true, { reach: "ok", creation: row })
        expect(byTestId(EXTENSION)).not.toBeNull()
        expect(byTestId(NOTE)).toBeNull()
      },
    )

    it("says nothing on a Mac row where 1Password sits beside other managers", async () => {
      await open(MAC_UA, false, { reach: "ok", creation: MAC_CHROME })
      expect(variant()).toBe("local")
      expect(byTestId(NOTE)).toBeNull()
      expect(byTestId("phone-steps-switch-local")).toBeNull()
    })

    it("opens on the key where no phone can be reached, with the same words as the way back", async () => {
      await open(WINDOWS, false, { reach: "no-hybrid", creation: WINDOWS_EDGE })
      expect(variant()).toBe("key")
      expect(byTestId(STEERED)).toBeNull()
      expect(byTestId("phone-steps-back")!.textContent).toBe(HAVE)
      await click("phone-steps-back")
      expect(variant()).toBe("local")
    })

    it("a retried key route whose phone is gone still leads back to this computer", async () => {
      await open(WINDOWS, false, {
        reach: "no-hybrid",
        creation: WINDOWS_EDGE,
        openOn: "key",
        from: "phone",
      })
      expect(variant()).toBe("key")
      expect(byTestId("phone-steps-back")!.textContent).toBe(HAVE)
      await click("phone-steps-back")
      expect(variant()).toBe("local")
      await fresh(MAC_UA, false, {
        reach: "no-hybrid",
        creation: MAC,
        openOn: "key",
        from: "phone",
      })
      expect(byTestId("phone-steps-back")!.getAttribute("aria-label")).toBe("Back")
    })

    it("a retry that carries the key itself as its origin falls back to what is still allowed", async () => {
      const { state, proceed } = holding("phone-steps", {
        reach: "no-hybrid",
        creation: PHONE,
        openOn: "key",
        from: "key",
      })
      await act(async () => root.render(<GateStep state={state} />))
      expect(variant()).toBe("key")
      expect(byTestId("phone-steps-back")).toBeNull()
      await click("phone-steps-continue")
      expect(proceed).toHaveBeenCalledWith("security-key", "key")
      await fresh(WINDOWS, false, {
        reach: "no-hybrid",
        creation: WINDOWS_EDGE,
        openOn: "key",
        from: "key",
      })
      expect(byTestId("phone-steps-back")!.textContent).toBe(HAVE)
      await click("phone-steps-back")
      expect(variant()).toBe("local")
      await fresh(WINDOWS, false, { reach: "ok", creation: PHONE, openOn: "key", from: "key" })
      expect(byTestId("phone-steps-back")!.getAttribute("aria-label")).toBe("Back")
      await click("phone-steps-back")
      expect(variant()).toBe("phone")
    })

    it("a sheet asked for this computer opens there whatever the count, unless an extension is over the limit", async () => {
      refused(3)
      await open(SAFARI_UA, false, { reach: "ok", creation: SAFARI, openOn: "local" })
      expect(variant()).toBe("local")
      expect(byTestId(STEERED)).toBeNull()
      await fresh(SAFARI_UA, true, { reach: "ok", creation: SAFARI, openOn: "local" })
      expect(variant()).toBe("phone")
      expect(byTestId(STEERED)!.textContent).toBe(PHONE_STEPS_COPY.local.steered.phone)
      expect(byTestId("phone-steps-switch-local")!.textContent).toBe(HAVE)
    })

    it("stays on this computer after a prompt that closed with nothing made", async () => {
      await open(SAFARI_UA, false, {
        reach: "ok",
        creation: SAFARI,
        openOn: "local",
        unfinished: true,
      })
      expect(variant()).toBe("local")
      expect(byTestId("phone-steps-unfinished")).not.toBeNull()
    })

    it("decides where it opens once: an extension that appears or vanishes later moves nothing", async () => {
      refused(3)
      await open(SAFARI_UA, false, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("phone")
      await open(SAFARI_UA, true, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("phone")
      expect(byTestId(STEERED)).toBeNull()
      await fresh(SAFARI_UA, true, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("phone")
      expect(byTestId(STEERED)!.textContent).toBe(PHONE_STEPS_COPY.local.steered.phone)
      clearLocalRefusals()
      await fresh(SAFARI_UA, true, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("local")
      await open(SAFARI_UA, false, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("local")
      await click("phone-steps-phone")
      await click("phone-steps-back")
      expect(variant()).toBe("local")
      await open(SAFARI_UA, false, { reach: "ok", creation: SAFARI })
      expect(variant()).toBe("local")
    })

    it("a fresh mount with the extension gone opens on the phone; a row with other managers stays here", async () => {
      await open(WINDOWS, true, { reach: "ok", creation: WINDOWS_EDGE })
      expect(variant()).toBe("local")
      await fresh(WINDOWS, false, { reach: "ok", creation: WINDOWS_EDGE })
      expect(variant()).toBe("phone")
      expect(byTestId(STEERED)).toBeNull()
      await fresh(WINDOWS, false, { reach: "ok", creation: WINDOWS_CHROME })
      expect(variant()).toBe("local")
    })
  })
})

const follows = (first: Element, second: Element) =>
  !!(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

describe("GateStep — the local variant", () => {
  it("offers this computer first, with the phone and the key under the facts", async () => {
    const { state, proceed } = holding("phone-steps", { reach: "ok", creation: MAC })
    await act(async () => root.render(<GateStep state={state} />))
    expect(variant()).toBe("local")
    const text = container.textContent!
    expect(text).toContain(PHONE_STEPS_COPY.local.title)
    expect(container.querySelector(".ww-phone-steps__sub")).toBeNull()
    expect(text).not.toContain("Scan QR code")
    expect(text).not.toContain(PHONE_STEPS_COPY.noPhone.note)
    expect(byTestId("phone-steps-unfinished")).toBeNull()
    const primary = byTestId("phone-steps-local")!
    expect(primary.textContent).toBe("Continue")
    // The one tip lists only this row's managers and the key; nothing warns.
    const tips = [...container.querySelectorAll('[role="tooltip"]')].map((t) => t.textContent)
    expect(tips).toHaveLength(1)
    expect(tips[0]).toContain("iCloud Keychain")
    expect(tips[0]).toContain("Google Password Manager")
    expect(tips[0]).not.toContain("1Password")
    expect(tips[0]).toContain("YubiKey")
    expect(text).not.toMatch(/lose|recovery/i)
    expect(text).toContain(PHONE_STEPS_COPY.docsLink)
    // Both alternates, under the facts, the phone first.
    const phone = byTestId("phone-steps-phone")!
    const key = byTestId("phone-steps-security-key")!
    expect(phone.textContent).toBe("Use my phone")
    expect(follows(primary, phone)).toBe(true)
    expect(follows(phone, key)).toBe(true)
    expect(text).toContain("agree to the Terms & Conditions")
    expect(byTestId("phone-steps")!.contains(document.activeElement)).toBe(false)
    await click("phone-steps-local")
    expect(proceed).toHaveBeenCalledWith("this-device", "local")
  })

  it("leaves a withdrawn manager out of the supported list", async () => {
    const withdrawn: LaptopCreation = {
      local: true,
      os: "macos",
      row: "macChrome",
      managers: ["apple"],
      withdrawn: ["gpm"],
    }
    const { state } = holding("phone-steps", { reach: "ok", creation: withdrawn })
    await act(async () => root.render(<GateStep state={state} />))
    const tips = [...container.querySelectorAll('[role="tooltip"]')].map((t) => t.textContent)
    expect(tips[0]).not.toContain("Google Password Manager")
  })

  it("the phone link shows the phone variant, whose Back returns to this computer and its link", async () => {
    const { state, proceed } = holding("phone-steps", { reach: "ok", creation: MAC })
    await act(async () => root.render(<GateStep state={state} />))
    await click("phone-steps-phone")
    expect(variant()).toBe("phone")
    expect(byTestId("phone-steps-continue")!.textContent).toBe("Show QR Code")
    expect(document.activeElement).toBe(byTestId("phone-steps-continue"))
    // Reached from this computer: a plain Back, not the "save it here" switch.
    expect(byTestId("phone-steps-back")!.getAttribute("aria-label")).toBe("Back")
    expect(byTestId("phone-steps-switch-local")).toBeNull()
    await click("phone-steps-back")
    expect(variant()).toBe("local")
    expect(document.activeElement).toBe(byTestId("phone-steps-phone"))
    expect(proceed).not.toHaveBeenCalled()
    await click("phone-steps-phone")
    await click("phone-steps-continue")
    expect(proceed).toHaveBeenCalledWith("phone", "phone")
  })

  it("the key link shows the key variant with Back; from the phone variant its back is the phone", async () => {
    const { state } = holding("phone-steps", { reach: "ok", creation: MAC })
    await act(async () => root.render(<GateStep state={state} />))
    await click("phone-steps-security-key")
    expect(variant()).toBe("key")
    expect(byTestId("phone-steps-back")!.getAttribute("aria-label")).toBe("Back")
    await click("phone-steps-back")
    expect(variant()).toBe("local")
    expect(document.activeElement).toBe(byTestId("phone-steps-security-key"))

    await click("phone-steps-phone")
    await click("phone-steps-security-key")
    expect(variant()).toBe("key")
    expect(byTestId("phone-steps-back")!.getAttribute("aria-label")).toBe("Back")
    await click("phone-steps-back")
    expect(variant()).toBe("phone")
  })

  it("opened on the phone variant, this computer is a switch away", async () => {
    const { state } = holding("phone-steps", { reach: "ok", creation: MAC, openOn: "phone" })
    await act(async () => root.render(<GateStep state={state} />))
    expect(variant()).toBe("phone")
    expect(byTestId("phone-steps-back")).toBeNull()
    expect(byTestId("phone-steps-switch-local")!.textContent).toBe(
      PHONE_STEPS_COPY.local.switchToLocal,
    )
    await click("phone-steps-switch-local")
    expect(variant()).toBe("local")
    expect(document.activeElement).toBe(byTestId("phone-steps-local"))
  })

  it("opened on the key variant, Back returns to the variant it came from", async () => {
    // Each sheet is its own mount: a re-opened sheet starts from the gate's variant, not the last.
    for (const from of ["local", "phone"] as const) {
      const { state } = holding("phone-steps", { reach: "ok", creation: MAC, openOn: "key", from })
      await act(async () => root.render(<GateStep key={from} state={state} />))
      expect(variant()).toBe("key")
      await click("phone-steps-back")
      expect(variant()).toBe(from)
    }
    // No phone to go back to: this computer it is.
    const { state } = holding("phone-steps", {
      reach: "no-hybrid",
      creation: MAC,
      openOn: "key",
      from: "local",
    })
    await act(async () => root.render(<GateStep key="no-hybrid" state={state} />))
    await click("phone-steps-back")
    expect(variant()).toBe("local")
  })

  it("a laptop that cannot reach a phone offers only the key beside this computer", async () => {
    const { state } = holding("phone-steps", { reach: "no-hybrid", creation: MAC })
    await act(async () => root.render(<GateStep state={state} />))
    expect(variant()).toBe("local")
    expect(byTestId("phone-steps-phone")).toBeNull()
    expect(byTestId("phone-steps-security-key")).not.toBeNull()
    // A phone variant asked for cannot be shown; this computer stays.
    const { state: asked } = holding("phone-steps", {
      reach: "no-hybrid",
      creation: MAC,
      openOn: "phone",
    })
    await act(async () => root.render(<GateStep key="asked" state={asked} />))
    expect(variant()).toBe("local")
  })

  it("the Chrome tip shows on the phone variant only where the snapshot asks for it", async () => {
    const { state } = holding("phone-steps", {
      reach: "ok",
      creation: { local: false, chromeTip: "apple" },
    })
    await act(async () => root.render(<GateStep state={state} />))
    expect(variant()).toBe("phone")
    // A label beside the supported passkeys; the reason is its tip.
    const row = byTestId("phone-steps-chrome-tip")!
    expect(row.closest(".ww-phone-steps__facts")).not.toBeNull()
    expect(row.querySelector("button")!.textContent).toBe(PHONE_STEPS_COPY.chromeTip.label)
    const tip = row.querySelector('[role="tooltip"]')!
    expect(tip.querySelector("strong")!.textContent).toBe(PHONE_STEPS_COPY.chromeTip.title)
    expect(tip.textContent).toContain("macOS 15.7.5 or a later macOS 15")
    expect(tip.textContent).toContain("macOS 26.4.1 or later")
    expect(container.querySelectorAll('[role="tooltip"]')).toHaveLength(2)
    expect(byTestId("phone-steps-switch-local")).toBeNull()
    // Another browser on Windows or Linux is pointed at Chrome's own manager.
    const { state: other } = holding("phone-steps", {
      reach: "ok",
      creation: { local: false, chromeTip: "gpm" },
    })
    await act(async () => root.render(<GateStep key="gpm" state={other} />))
    expect(byTestId("phone-steps-chrome-tip")!.querySelector("p")!.textContent).toBe(
      PHONE_STEPS_COPY.chromeTip.gpm,
    )
  })

  it("says the setup didn't finish when the sheet re-opens after a closed prompt", async () => {
    const { state } = holding("phone-steps", {
      reach: "ok",
      creation: MAC,
      openOn: "local",
      unfinished: true,
    })
    await act(async () => root.render(<GateStep state={state} />))
    const line = byTestId("phone-steps-unfinished")!
    expect(line.textContent).toBe(PHONE_STEPS_COPY.local.unfinished)
    expect(line.getAttribute("role")).toBe("alert")
    expect(follows(line, byTestId("phone-steps-local")!)).toBe(true)
  })

  it("keeps the split between the heading and this computer's button", async () => {
    const { state } = holding("phone-steps", { reach: "ok", creation: MAC })
    await act(async () =>
      root.render(<GateStep state={state} details={<p data-testid="split">You keep $18</p>} />),
    )
    const split = byTestId("split")!
    expect(follows(container.querySelector(".ww-phone-steps__heading")!, split)).toBe(true)
    expect(follows(split, byTestId("phone-steps-local")!)).toBe(true)
  })
})

describe("PhoneSteps", () => {
  it("waits with a heading and a loading button until the browser has answered", async () => {
    const onChoose = vi.fn()
    await act(async () => root.render(<PhoneSteps reach="unknown" onChoose={onChoose} loading />))
    expect(variant()).toBe("loading")
    expect(container.textContent).toContain(PHONE_STEPS_COPY.local.title)
    expect(byTestId("phone-steps-loading")).not.toBeNull()
    expect(byTestId("phone-steps-continue")).toBeNull()
    expect(byTestId("phone-steps-local")).toBeNull()
    expect(byTestId("phone-steps-security-key")).toBeNull()
    await act(async () => root.render(<PhoneSteps reach="ok" creation={MAC} onChoose={onChoose} />))
    expect(variant()).toBe("local")
  })

  it("holds both routes while the signup is held", async () => {
    const onChoose = vi.fn()
    await act(async () => root.render(<PhoneSteps reach="ok" onChoose={onChoose} disabled />))
    const button = byTestId("phone-steps-continue") as HTMLButtonElement
    const link = byTestId("phone-steps-security-key") as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(link.disabled).toBe(true)
    await act(async () => {
      button.click()
      link.click()
    })
    expect(onChoose).not.toHaveBeenCalled()
  })

  it("keeps a key pick through a hold, and holds the way back with it", async () => {
    const onChoose = vi.fn()
    await act(async () => root.render(<PhoneSteps reach="ok" onChoose={onChoose} />))
    await click("phone-steps-security-key")
    await act(async () => root.render(<PhoneSteps reach="ok" onChoose={onChoose} disabled />))
    const button = byTestId("phone-steps-continue") as HTMLButtonElement
    const back = byTestId("phone-steps-back") as HTMLButtonElement
    expect(button.textContent).toBe("Create account with my security key")
    expect(button.disabled).toBe(true)
    expect(back.disabled).toBe(true)
    await act(async () => {
      button.click()
      back.click()
    })
    expect(onChoose).not.toHaveBeenCalled()
    await act(async () => root.render(<PhoneSteps reach="ok" onChoose={onChoose} />))
    expect(byTestId("phone-steps-continue")!.textContent).toBe(
      "Create account with my security key",
    )
    await click("phone-steps-continue")
    expect(onChoose).toHaveBeenCalledWith(["security-key"], "phone")
  })
})
