import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"

type Props = {
  title?: string
  children?: React.ReactNode
  onClick?: () => void
  onClose?: () => void
}
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: () => null,
  GradientText: () => null,
  Icon: () => null,
  TextField: () => null,
  PrimaryGradientButton: ({ title, onClick }: Props) => <button onClick={onClick}>{title}</button>,
}))
vi.mock("../src/ui/Modal", () => ({
  Modal: ({ onClose, children }: Props) => (
    <div>
      {onClose && <button onClick={onClose}>Close</button>}
      {children}
    </div>
  ),
}))
vi.mock("@obsidion/front-core", async (actual) => ({
  ...(await actual<object>()),
  useAztecContext: () => ({ rollupAddress: "0xrollup", obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  RequestStorage: { get: () => ({}) },
  useAssetContext: () => ({ tokenService: { fetchTokenInformation: async () => ({}) } }),
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "alice" }),
}))
vi.mock("../src/features/onboarding/webRegistration", () => ({
  useTagPresentationPending: () => false,
}))
let signal: AbortSignal | undefined
type Opts = { onWaiting: () => void; signal: AbortSignal }
vi.mock("../src/features/requests/requestLinkCreation", () => ({
  createPublishedRequestLink: (_d: unknown, _i: unknown, opts: Opts) => {
    signal = opts.signal
    opts.onWaiting()
    return new Promise(() => {})
  },
}))

const { RequestPaylinkModal } = await import("../src/features/receive/RequestPaylinkModal")
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it("shows the wait, can close while it waits, and abandons the attempt on unmount", async () => {
  const host = document.createElement("div")
  const root = createRoot(host)
  const onClose = vi.fn()
  await act(async () => root.render(<RequestPaylinkModal onClose={onClose} onCreated={vi.fn()} />))
  const click = (text: string) =>
    act(async () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === text)!.click(),
    )
  await click("Request funds")
  await click("Create request link")
  expect(host.textContent).toContain("Waiting for your registration…")
  await click("Close")
  expect(onClose).toHaveBeenCalledOnce()
  expect(signal?.aborted).toBe(false)
  act(() => root.unmount())
  expect(signal?.aborted).toBe(true)
})
