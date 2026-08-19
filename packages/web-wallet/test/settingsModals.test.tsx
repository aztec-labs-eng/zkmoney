import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "testnet" }) }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "honk", address: "0xabc", claimedAt: 1 }),
}))
vi.mock("../src/lib/analytics", () => ({
  analyticsUrl: "http://api.test",
  appVersion: "test",
  sessionId: () => "sid",
}))
// jsdom can't render the DS liquid-glass optics; behavior is what's under test here.
vi.mock("@obsidion/web-ds", () => ({
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  IconCircle: ({ name }: { name: string }) => <i data-icon={name} />,
  RowChevron: () => <i data-icon="chevron" />,
  GradientToggle: ({ isOn, onChange }: { isOn: boolean; onChange?: (on: boolean) => void }) => (
    <button role="switch" aria-checked={isOn} onClick={() => onChange?.(!isOn)} />
  ),
  SettingsRow: ({ label, trailing, onClick }: never & Record<string, unknown>) => (
    <div onClick={onClick as () => void}>
      {label as string}
      {trailing as never}
    </div>
  ),
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick?: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick}>
      {ariaLabel}
    </button>
  ),
}))

import { FeedbackModal } from "../src/features/settings/FeedbackModal"
import { ReportBugModal } from "../src/features/settings/ReportBugModal"

const fetchMock = vi.fn()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)!

const textarea = () => container.querySelector("textarea")!

function type(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!
  act(() => {
    setter.call(textarea(), value)
    textarea().dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("FeedbackModal", () => {
  it("enables Send on a rating OR text, submits, and reports success", async () => {
    fetchMock.mockResolvedValue({ ok: true })
    const onSubmitted = vi.fn()
    act(() => root.render(<FeedbackModal onClose={() => {}} onSubmitted={onSubmitted} />))

    expect(button("Send feedback").disabled).toBe(true)
    act(() => button("Good").click())
    expect(button("Good").getAttribute("aria-checked")).toBe("true")
    expect(button("Send feedback").disabled).toBe(false)

    // Single-choice: picking Bad unpicks Good.
    act(() => button("Bad").click())
    expect(button("Good").getAttribute("aria-checked")).toBe("false")

    await act(async () => button("Send feedback").click())
    expect(onSubmitted).toHaveBeenCalled()
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      context: "feedback",
      detail: "rating: bad",
    })
  })

  it("a failed submit shows the error and preserves the text", async () => {
    fetchMock.mockResolvedValue({ ok: false })
    const onSubmitted = vi.fn()
    act(() => root.render(<FeedbackModal onClose={() => {}} onSubmitted={onSubmitted} />))
    type("my precious feedback")
    await act(async () => button("Send feedback").click())
    expect(onSubmitted).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/Couldn't send/)
    expect(textarea().value).toBe("my precious feedback")
  })
})

describe("ReportBugModal", () => {
  it("requires a description; attach shows a removable chip; oversize files are rejected", async () => {
    act(() => root.render(<ReportBugModal onClose={() => {}} onSubmitted={() => {}} />))
    expect(button("Submit").disabled).toBe(true)
    type("Balance not updating")
    expect(button("Submit").disabled).toBe(false)

    const input = container.querySelector<HTMLInputElement>('[data-testid="bug-attachment-input"]')!
    const pick = (file: File) => {
      Object.defineProperty(input, "files", { value: [file], configurable: true })
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }))
      })
    }

    pick(new File([new Uint8Array(10)], "notes.pdf", { type: "application/pdf" }))
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/images/)

    pick(new File([new Uint8Array(10)], "shot.png", { type: "image/png" }))
    const chip = container.querySelector('[data-testid="bug-attachment-chip"]')!
    expect(chip.textContent).toContain("shot.png")

    act(() => chip.querySelector<HTMLButtonElement>('[aria-label="Remove file"]')!.click())
    expect(container.querySelector('[data-testid="bug-attachment-chip"]')).toBeNull()
  })

  it("a failed submit preserves the description", async () => {
    fetchMock.mockRejectedValue(new Error("offline"))
    act(() => root.render(<ReportBugModal onClose={() => {}} onSubmitted={() => {}} />))
    type("it broke")
    await act(async () => button("Submit").click())
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/Couldn't send/)
    expect(textarea().value).toBe("it broke")
  })
})
