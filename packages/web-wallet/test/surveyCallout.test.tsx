/**
 * The Home survey bubble opens the survey, and stays gone once the survey is sent or dismissed.
 * The sheet prefills the tip tag and needs a handle once a follow-up channel is picked.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../src/ui/Modal", () => ({
  Modal: ({ children }: { children?: React.ReactNode }) => <div role="dialog">{children}</div>,
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button type="button" disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel?: string; onClick?: () => void }) => (
    <button type="button" aria-label={ariaLabel} onClick={onClick} />
  ),
}))
const sendFeedback = vi.fn(async (_payload: unknown) => true)
vi.mock("../src/lib/feedback", () => ({ sendFeedback }))

const { SurveyCallout, SURVEY_DONE_KEY } = await import("../src/ui/SurveyCallout")
const { deviceStorage } = await import("../src/platform/storage/rollupStorage")

describe("SurveyCallout", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const show = () => act(async () => root.render(<SurveyCallout tag="alice" />))
  const byLabel = (label: string) => container.querySelector<HTMLElement>(`[aria-label='${label}']`)
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === text)!
  const click = (el: HTMLElement) => act(async () => el.click())
  const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) =>
    act(async () => {
      const proto = Object.getPrototypeOf(el) as object
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value)
      el.dispatchEvent(new Event("input", { bubbles: true }))
    })

  it("dismisses for good", async () => {
    await show()
    await click(byLabel("Dismiss survey")!)
    expect(byLabel("Open survey")).toBeNull()
    expect(deviceStorage.getItem(SURVEY_DONE_KEY)).toBe("true")
  })

  it("does not show once done", async () => {
    deviceStorage.setItem(SURVEY_DONE_KEY, "true")
    await show()
    expect(byLabel("Open survey")).toBeNull()
  })

  it("sends answers with the tip tag and follow-up contact", async () => {
    await show()
    await click(byLabel("Open survey")!)
    expect(container.textContent).toContain("$50–$100")
    expect(container.querySelector<HTMLInputElement>("input[placeholder='@yourtag']")!.value).toBe(
      "@alice",
    )
    const send = button("Send answers")
    expect(send.disabled).toBe(true)

    await click(button("Trying Aztec"))
    expect(send.disabled).toBe(false)
    await click(button("Private payments to friends"))
    await click(button("Telegram"))
    expect(send.disabled).toBe(true)
    await type(byLabel("Your Telegram username") as HTMLInputElement, "@alice_tg")
    expect(send.disabled).toBe(false)

    await click(send)
    expect(sendFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "survey",
        reason: ["Trying Aztec"],
        keep: ["Private payments to friends"],
        tipTag: "@alice",
        contact: { channel: "telegram", handle: "@alice_tg" },
      }),
    )
    expect(container.textContent).toContain("We'll reach out on Telegram.")
    expect(deviceStorage.getItem(SURVEY_DONE_KEY)).toBe("true")
  })
})
