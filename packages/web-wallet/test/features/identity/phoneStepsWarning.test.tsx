import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  KEPT_PASSKEY_API_KEY,
  type LaptopCreation,
  SIGN_UP_SHEET_COPY,
} from "@obsidion/passkey-web"
import { PhoneSteps } from "../../../src/features/identity/PhoneSteps"
import { OnboardingSpinnerBody } from "../../../src/features/onboarding/OnboardingCard"
import { openTestSession } from "../../support/session"

/** The warning sits above whatever is running: the drawn-tag sheet's button, or the spinner. */
describe("the extension warning in the busy presentations", () => {
  let container: HTMLDivElement
  let root: Root
  const alert = () =>
    container.querySelector<HTMLElement>('[data-testid="phone-steps-extension-warning"]')
  const order = (after: string) =>
    alert()!.compareDocumentPosition(container.querySelector(after)!) &
    Node.DOCUMENT_POSITION_FOLLOWING

  beforeEach(() => {
    openTestSession()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("the running sheet shows it above its button, and only while busy", async () => {
    await act(async () =>
      root.render(
        <PhoneSteps
          reach="unknown"
          busy="Creating your passkey…"
          warning={SIGN_UP_SHEET_COPY.extensionWarning}
          tag="brisk-otter"
          onChoose={() => {}}
        />,
      ),
    )
    expect(alert()?.textContent).toBe(SIGN_UP_SHEET_COPY.extensionWarning)
    expect(alert()?.getAttribute("role")).toBe("alert")
    expect(order('[data-testid="phone-steps-loading"]')).toBeTruthy()
    await act(async () =>
      root.render(
        <PhoneSteps
          reach="unknown"
          loading
          warning={SIGN_UP_SHEET_COPY.extensionWarning}
          onChoose={() => {}}
        />,
      ),
    )
    expect(alert()).toBeNull()
  })

  it("the spinner body shows it above the spinner", async () => {
    await act(async () =>
      root.render(
        <OnboardingSpinnerBody
          label="Creating your passkey…"
          warning={SIGN_UP_SHEET_COPY.extensionWarning}
        />,
      ),
    )
    expect(alert()?.textContent).toBe(SIGN_UP_SHEET_COPY.extensionWarning)
    expect(order(".ww-invite-spinner__label")).toBeTruthy()
    await act(async () => root.render(<OnboardingSpinnerBody label="Creating your passkey…" />))
    expect(alert()).toBeNull()
  })
})

describe("the Windows Hello lines on Chrome on Windows", () => {
  const WINDOWS_CHROME_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
  const WINDOWS: LaptopCreation = {
    local: true,
    os: "windows",
    row: "windowsChrome",
    managers: ["gpm", "1password"],
    withdrawn: [],
  }
  let container: HTMLDivElement
  let root: Root
  let ua: { mockRestore: () => void }
  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const advice = () => byTestId("phone-steps-advice")!
  const show = (creation: LaptopCreation) =>
    act(async () =>
      root.render(<PhoneSteps reach="unknown" creation={creation} onChoose={() => {}} />),
    )

  beforeEach(() => {
    openTestSession()
    ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS_CHROME_UA)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    ua.mockRestore()
  })

  it("warns under This computer, outside the live region, where the row admits Windows Hello", async () => {
    await show({ ...WINDOWS, managers: ["gpm", "windows_hello", "1password"] })
    const warning = byTestId("phone-steps-hello-warning")!
    expect(advice().contains(warning)).toBe(false)
    expect(warning.textContent).toContain(SIGN_UP_SHEET_COPY.computer.helloWarning.note)
    await act(async () => byTestId("phone-steps-choice")!.click())
    await act(async () => byTestId("phone-steps-option-phone-or-key")!.click())
    expect(byTestId("phone-steps-hello-warning")).toBeNull()
  })

  it("says on Windows 10, before the prompt, that Windows Hello can't hold the passkey", async () => {
    await show({ ...WINDOWS, windows10: true })
    expect(advice().textContent).toContain(SIGN_UP_SHEET_COPY.computer.windows10)
    expect(byTestId("phone-steps-hello-warning")).toBeNull()
  })
})

describe("the Proton Pass option on Chrome on a Mac", () => {
  const MAC_CHROME_UA =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
  const MAC: LaptopCreation = {
    local: true,
    os: "macos",
    row: "macChrome",
    managers: ["apple", "gpm", "1password", "proton"],
    withdrawn: [],
  }
  let container: HTMLDivElement
  let root: Root
  let ua: { mockRestore: () => void }
  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const advice = () => byTestId("phone-steps-advice")!
  const show = () =>
    act(async () => root.render(<PhoneSteps reach="ok" creation={MAC} onChoose={() => {}} />))
  /** The wrapper the page-start lock keeps aside for Proton Pass's creation. */
  const keepWrapper = () =>
    Object.defineProperty(globalThis, KEPT_PASSKEY_API_KEY, {
      value: { create: () => Promise.resolve(null) },
      configurable: true,
    })

  beforeEach(() => {
    ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC_CHROME_UA)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    ua.mockRestore()
    delete (globalThis as Record<string, unknown>)[KEPT_PASSKEY_API_KEY]
  })

  it("opens the sheet where the lock kept its wrapper, with its tip outside the live region", async () => {
    keepWrapper()
    await show()
    expect(byTestId("phone-steps")!.dataset.choice).toBe("proton")
    const tip = byTestId("phone-steps-proton-warning")!
    expect(advice().contains(tip)).toBe(false)
    expect(tip.textContent).toContain(SIGN_UP_SHEET_COPY.proton.warning.note)
    expect(byTestId("phone-steps-hello-warning")).toBeNull()
    await act(async () => byTestId("phone-steps-choice")!.click())
    await act(async () => byTestId("phone-steps-option-computer")!.click())
    expect(byTestId("phone-steps-proton-warning")).toBeNull()
  })

  it("is absent where no wrapper was kept", async () => {
    await show()
    expect(byTestId("phone-steps")!.dataset.choice).toBe("computer")
    await act(async () => byTestId("phone-steps-choice")!.click())
    expect(byTestId("phone-steps-option-proton")).toBeNull()
    expect(byTestId("phone-steps-proton-warning")).toBeNull()
  })
})
