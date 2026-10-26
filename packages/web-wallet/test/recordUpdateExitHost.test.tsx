import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ l1ChainId: 1 }),
  l1ChainFor: () => ({ name: "Ethereum" }),
}))
vi.mock("@obsidion/web-ds", () => ({ ConfirmationSheetDetailRow: () => null }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({ failureCode: () => "x", fireEvent: vi.fn() }))
vi.mock("../src/features/cutover/account", () => ({ cutoverAccount: () => undefined }))
vi.mock("../src/features/migration/recordUpdateSelfSend", () => ({ selfSendRecordUpdate: vi.fn() }))
vi.mock("../src/features/withdraw/ManualExitSheet", () => ({
  ManualExitSheet: (p: { title: string; onClose: () => void }) => (
    <button onClick={p.onClose}>{p.title}</button>
  ),
}))

const { openRecordUpdateExit, RecordUpdateExitHost } = await import(
  "../src/features/migration/RecordUpdateExitModal"
)

const exit = {
  record: { id: "run", binding: "b", phase: "awaitingMessages", allowance: "spent" },
  registration: vi.fn(),
} as never
let root: Root
let host: HTMLDivElement
const text = () => host.textContent

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it("keeps the sheet open until the user closes it, whatever opened it", async () => {
  await act(async () => root.render(<RecordUpdateExitHost />))
  expect(text()).toBe("")
  await act(async () => openRecordUpdateExit(exit))
  expect(text()).toBe("Account update taking too long")
  await act(async () => host.querySelector("button")!.click())
  expect(text()).toBe("")
})

it("closes the sheet when the host unmounts, so the next session starts without it", async () => {
  await act(async () => root.render(<RecordUpdateExitHost />))
  await act(async () => openRecordUpdateExit(exit))
  await act(async () => root.render(<></>))
  await act(async () => root.render(<RecordUpdateExitHost />))
  expect(text()).toBe("")
})
