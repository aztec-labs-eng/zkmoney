// Guard: closing during verification works, and a late error is ignored.
import React, { act, StrictMode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { RegistryTagResolution } from "@obsidion/front-core"

const mocks = vi.hoisted(() => ({
  report: vi.fn(),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  CONNECT_BACK_VERSION: 1,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  decodeInline: vi.fn(),
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientInitialAvatar: () => null,
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Spinner: () => null,
  avatarColors: () => [],
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
}))
vi.mock("../../../src/errors/errorModal", () => ({ showReportableError: mocks.report }))
vi.mock("../../../src/platform/xmtp/xmtpLifecycle", () => ({ getXmtpSender: () => null }))
vi.mock("../../../src/features/contacts/ContactsScreen/ContactsScreen", () => ({
  ContactsScreen: () => <div>Directory background</div>,
}))

const { decodeInline } = await import("@obsidion/front-core")
const { ConnectReceiveScreen } = await import("../../../src/features/contacts/ConnectReceiveScreen")
const { captureConnectStash } = await import("@obsidion/wallet-features/connectStash")
const { tabStash } = await import("../../../src/platform/storage/tabStash")
const { inSession, openTestSession } = await import("../../support/session")
const { setIdentity } = await import("../../support/identity")
const { assignReads } = await import("../../support/fakeReads")
let root: Root
let container: HTMLDivElement
/** Settles the Registry read the verification waits on. */
let answer: (resolution: RegistryTagResolution) => void

beforeEach(async () => {
  vi.resetAllMocks()
  assignReads(openTestSession().page.chain, {
    resolveTag: () =>
      new Promise<RegistryTagResolution>((settle) => {
        answer = settle
      }),
  })
  await setIdentity({ handle: "me" })
  vi.mocked(decodeInline).mockReturnValue({
    version: "1.0:testnet",
    kind: "handshake",
    xmtpHandle: `0x${"ab".repeat(20)}`,
    uuid: "a1b2c3d4-e5f6-4a7b-89ab-cdef01234567",
    l2Address: `0x${"2".repeat(64)}`,
    tag: "alice",
  })
  captureConnectStash({ pathname: "/connect", hash: "#packet" }, tabStash)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})
async function render() {
  await act(async () =>
    root.render(
      inSession(
        <StrictMode>
          <MemoryRouter initialEntries={["/connect"]}>
            <Routes>
              <Route path="/connect" element={<ConnectReceiveScreen />} />
              <Route path="/contacts" element={<div>Contacts destination</div>} />
            </Routes>
          </MemoryRouter>
        </StrictMode>,
      ),
    ),
  )
}

it.each(["close", "escape", "backdrop"])(
  "allows %s during verification and ignores late errors",
  async (method) => {
    await render()
    const dialog = container.querySelector("dialog")!
    await act(async () => {
      if (method === "close")
        container.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click()
      else if (method === "backdrop") dialog.click()
      else
        dialog.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        )
    })
    expect(container.textContent).toBe("Contacts destination")
    await act(async () =>
      answer({ status: "resolved", l2Address: `0x${"9".repeat(64)}` } as RegistryTagResolution),
    )
    expect(mocks.report).not.toHaveBeenCalled()
  },
)
