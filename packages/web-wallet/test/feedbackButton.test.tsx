/**
 * The sidebar feedback sheet is the user survey until it is sent, then the feedback sheet.
 * The survey prefills the tip tag and needs a handle once a follow-up channel is picked.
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

const { FeedbackSheet, SURVEY_DONE_KEY } = await import("../src/ui/FeedbackButton")
const { deviceStorage } = await import("../src/platform/storage/rollupStorage")

describe("FeedbackSheet", () => {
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

  const show = () => act(async () => root.render(<FeedbackSheet tag="alice" onClose={() => {}} />))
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

  it("is the feedback sheet once the survey is sent", async () => {
    deviceStorage.setItem(SURVEY_DONE_KEY, "true")
    await show()
    expect(button("Send feedback")).toBeDefined()
    expect(container.textContent).not.toContain("$50–$100")
  })

  it("steps through one question at a time and sends the answers", async () => {
    await show()
    expect(container.textContent).toContain("Question 1 of 5")
    expect(button("Next").disabled).toBe(true)
    await click(button("Trying Aztec"))
    await click(button("Next"))

    expect(container.textContent).toContain("Question 2 of 5")
    expect(button("Trying Aztec")).toBeUndefined()
    await click(byLabel("Back")!)
    expect(button("Trying Aztec").getAttribute("aria-pressed")).toBe("true")
    await click(button("Next"))
    expect(button("Next").disabled).toBe(true)
    await click(button("Private payments to friends"))
    await click(button("Next"))

    await type(byLabel("How is the app working for you today?") as HTMLTextAreaElement, "Fast")
    await click(button("Next"))
    await click(button("Skip"))

    expect(container.textContent).toContain("Question 5 of 5")
    expect(container.textContent).toContain("$50–$100")
    expect((byLabel("Send my tip to") as HTMLInputElement).value).toBe("@alice")
    const send = button("Send answers")
    expect(send.disabled).toBe(false)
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
        today: "Fast",
        text: "",
        tipTag: "@alice",
        contact: { channel: "telegram", handle: "@alice_tg" },
      }),
    )
    expect(container.textContent).toContain("We'll reach out on Telegram.")
    expect(byLabel("Back")).toBeNull()
    expect(deviceStorage.getItem(SURVEY_DONE_KEY)).toBe("true")
  })
})
