import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))
const { saveWalletIdentity } = await import("../../../src/session/account")
const { readDeviceKey, saveSetting, writeDeviceKeys } = await import(
  "../../../src/platform/storage/deviceKeys"
)
const { AnalyticsConsentPrompt } = await import(
  "../../../src/features/onboarding/AnalyticsConsentModal/AnalyticsConsentModal"
)

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal = vi.fn()
  await writeDeviceKeys({ analyticsConsent: null })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const render = () => act(async () => root.render(<AnalyticsConsentPrompt />))
const prompt = () => container.querySelector("dialog")

describe("AnalyticsConsentPrompt", () => {
  it("waits for the tag to confirm, then asks once and saves the answer", async () => {
    await saveWalletIdentity({ address: "0x1", claimedAt: 1, handle: "taga", pending: true })
    await render()
    expect(prompt()).toBeNull()

    await act(() => saveWalletIdentity({ address: "0x1", claimedAt: 1, handle: "taga" }))
    expect(prompt()).not.toBeNull()

    await act(async () => container.querySelector<HTMLButtonElement>("button:last-child")!.click())
    expect(readDeviceKey("analyticsConsent")).toBe("false")
    expect(prompt()).toBeNull()
  })

  it("asks nothing before a wallet exists or after an answer", async () => {
    await render()
    expect(prompt()).toBeNull()
    await saveWalletIdentity({ address: "0x1", claimedAt: 1, handle: "taga" })
    await saveSetting("analyticsConsent", true)
    await render()
    expect(prompt()).toBeNull()
  })
})
