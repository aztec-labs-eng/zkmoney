import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CodeForm, ReceiveCode } from "../src/features/receive/receiveCode"

const state = vi.hoisted(() => ({
  code: undefined as ReceiveCode | undefined,
  generate: vi.fn(),
  share: vi.fn(),
  navigate: vi.fn(),
  fireEvent: vi.fn(),
}))
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  fireEvent: state.fireEvent,
}))
vi.mock("react-router-dom", () => ({ useNavigate: () => state.navigate }))
vi.mock("../src/features/onboarding/openRegistration", () => ({
  useRegistrationDepositOwed: () => false,
}))
vi.mock("../src/features/payments/PaymentsScreen", () => ({
  PaymentsScreen: () => <p>Payments home</p>,
}))
vi.mock("../src/features/receive/useReceiveCode", () => ({
  useReceiveCode: () => ({
    ready: true,
    code: state.code,
    generate: async (form: CodeForm) => {
      const code = await state.generate(form)
      state.code = code
      return code
    },
    showCode: vi.fn(),
  }),
}))
vi.mock("../src/ui/hooks", () => ({
  useWakeLock: () => {},
  useLinkSharing: (url?: string) => ({ copied: false, share: () => state.share(url) }),
}))
vi.mock("../src/ui/Modal", () => ({
  Modal: ({ children, label }: { children: ReactNode; label: string }) => (
    <section role="dialog" aria-label={label}>
      {children}
    </section>
  ),
}))
vi.mock("../src/ui/PayModalChrome", () => ({
  PayModalChrome: ({
    title,
    subtitle,
    note,
    onBack,
    onClose,
  }: {
    title: string
    subtitle: ReactNode
    note?: ReactNode
    onBack?: () => void
    onClose: () => void
  }) => (
    <>
      <h2>{title}</h2>
      <span>{subtitle}</span>
      {note}
      {onBack && <button onClick={onBack}>Back</button>}
      <button onClick={onClose}>Close</button>
    </>
  ),
}))
vi.mock("../src/ui/StyledQr", () => ({
  StyledQr: ({ value }: { value: string }) => <svg data-uri={value} />,
}))
vi.mock("@obsidion/web-ds", () => ({
  Icon: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    isLoading,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    isLoading?: boolean
    onClick?: () => void
  }) => (
    <button disabled={isDisabled || isLoading} onClick={onClick}>
      {title}
    </button>
  ),
  TextField: ({
    label,
    value,
    onChange,
    error,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    error?: string
  }) => (
    <label>
      {label}
      <input value={value} onChange={(event) => onChange(event.target.value)} />
      {error && <span>{error}</span>}
    </label>
  ),
}))

const { RequestLinkScreen } = await import("../src/features/requests/RequestLinkScreen")
let host: HTMLDivElement
let root: Root
const button = (title: string) =>
  [...host.querySelectorAll("button")].find((node) => node.textContent === title)
const fill = (index: number, value: string) =>
  act(() => {
    const input = host.querySelectorAll("input")[index]
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const click = async (title: string) =>
  act(async () => {
    button(title)!.click()
  })

beforeEach(() => {
  state.code = undefined
  state.generate.mockReset().mockImplementation(async (form: CodeForm) => ({
    requestId: "request",
    url: "https://wallet.test/request#code",
    amount: Number(form.amountInput) || 0,
    note: form.noteInput,
    expiresAt: 1,
  }))
  state.share.mockReset()
  state.navigate.mockReset()
  state.fireEvent.mockReset()
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
  act(() => root.render(<RequestLinkScreen />))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("request link sheet", () => {
  it("closes to Payments", async () => {
    await click("Close")
    expect(state.navigate).toHaveBeenCalledWith("/payments", { replace: true })
  })
  it("generates an any-amount code only after Generate link is pressed", async () => {
    expect(state.generate).not.toHaveBeenCalled()
    expect(button("Generate link")!.disabled).toBe(false)
    expect(host.querySelector("svg")).toBeNull()
    await click("Generate link")
    expect(state.generate).toHaveBeenCalledWith({ amountInput: "", noteInput: "" })
    expect(host.textContent).toContain("Any amount")
    expect(host.querySelector("svg")?.getAttribute("data-uri")).toBe(
      "https://wallet.test/request#code",
    )
    await click("Share link")
    expect(state.share).toHaveBeenCalledWith("https://wallet.test/request#code")
  })

  it("preserves entered details when returning from the code step", async () => {
    fill(0, "12.5")
    fill(1, "Lunch")
    expect(state.generate).not.toHaveBeenCalled()
    await click("Generate link")
    expect(state.generate).toHaveBeenCalledWith({ amountInput: "12.5", noteInput: "Lunch" })
    await click("Back")
    expect([...host.querySelectorAll("input")].map((input) => input.value)).toEqual([
      "12.5",
      "Lunch",
    ])
  })

  it("counts a request when its QR is shown, without counting sharing again", async () => {
    expect(state.fireEvent).not.toHaveBeenCalled()
    fill(0, "12.5")
    await click("Generate link")
    expect(state.fireEvent).toHaveBeenCalledWith("request_created", {
      source: "link",
      amount_bucket: "<50",
    })
    await click("Share link")
    expect(state.fireEvent).toHaveBeenCalledTimes(1)
  })

  it("rejects a provided zero amount while accepting an empty amount", () => {
    fill(0, "0")
    expect(button("Generate link")!.disabled).toBe(true)
    fill(0, "")
    expect(button("Generate link")!.disabled).toBe(false)
  })

  it("keeps generation failures in the details step and permits a retry", async () => {
    state.generate.mockRejectedValueOnce(new Error("Couldn't prepare the request"))
    await click("Generate link")
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't prepare the request")
    expect(button("Share link")).toBeUndefined()
    expect(button("Generate link")!.disabled).toBe(false)
    await click("Generate link")
    expect(button("Share link")).toBeDefined()
  })
})
