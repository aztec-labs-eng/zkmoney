// @vitest-environment-options {"url":"http://localhost/?=demo"}
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { ScannerModal } from "../../src/features/scan/ScannerModal"
import { PreWalletEndpointsModal } from "../../src/ui/EndpointsModal"
import { StyledQr } from "../../src/ui/StyledQr"
import { writeClipboard } from "../../src/ui/hooks"

vi.hoisted(() => vi.stubEnv("VITE_SIGNUP_DEMO", "true"))

let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
    unobserve() {}
  })
  host = document.body.appendChild(document.createElement("div"))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it("shows the scanner without requesting the camera or resolving a pasted code", async () => {
  const getUserMedia = vi.fn()
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } })
  const resolvePayload = vi.fn()
  await act(async () => root.render(
    <ScannerModal onClose={vi.fn()} onDestination={vi.fn()} resolvePayload={resolvePayload} />,
  ))
  const input = host.querySelector("input")!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "@alice")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
  const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!
  expect(submit.disabled).toBe(false)
  await act(async () => submit.click())
  expect(getUserMedia).not.toHaveBeenCalled()
  expect(resolvePayload).not.toHaveBeenCalled()
})

it("does not read saved endpoint credentials or allow editing them", () => {
  localStorage.setItem("webwallet.endpoints", JSON.stringify({ node: "https://unit.invalid", nodeApiKey: "fixture-key" }))
  const config = { endpoints: { node: {}, l1Rpc: {}, enclave: {} } } as never
  act(() => root.render(<PreWalletEndpointsModal config={config} onClose={vi.fn()} />))
  const inputs = [...host.querySelectorAll("input")]
  expect(inputs.length).toBeGreaterThan(0)
  expect(inputs.every((input) => input.disabled && input.value === "")).toBe(true)
})

it("renders an inert QR and does not copy an address using the clipboard or its fallback", async () => {
  const writeText = vi.fn()
  vi.stubGlobal("navigator", { clipboard: { writeText } })
  act(() => root.render(<StyledQr value="https://example.invalid/pay" label="Your pay code" />))
  const payload = host.querySelector('[role="img"]')!.getAttribute("data-uri")
  expect(payload).toBeTruthy()
  expect(URL.canParse(payload!)).toBe(false)
  expect(await writeClipboard("fixture address")).toBe(false)
  expect(writeText).not.toHaveBeenCalled()
})
