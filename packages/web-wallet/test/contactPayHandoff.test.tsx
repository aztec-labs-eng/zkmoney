import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  pay: vi.fn(),
  getEntries: vi.fn(async () => []),
  lookUp: vi.fn(async () => null),
}))
vi.mock("../src/features/operations/operations", async () =>
  (await import("./support/fakeOperations")).fakeOperationsModule(),
)
vi.mock("@obsidion/front-core", () => ({
  ContactStorage: { get: () => ({ getEntries: m.getEntries }) },
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ walletBalance: "100", assetsLoaded: false }),
  TxInFlightError: class TxInFlightError extends Error {},
}))
vi.mock("@obsidion/web-ds", () => ({ Icon: () => null, GradientSpinner: () => null }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "unknown",
  lapTimer: () => () => 0,
  amountBucket: () => "<50",
  requestAmountBucket: () => "<50",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/ui/format", () => ({ parseAmount: Number, floorToCents: () => "100" }))
vi.mock("../src/ui/PayModalChrome", () => ({ PayModalChrome: () => null }))
vi.mock("../src/platform/xmtp/MessagingBanner", () => ({ MessagingBanner: () => null }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "me" }),
}))
vi.mock("../src/features/contacts/unsavedContact", () => ({ lookUpUnsavedContact: m.lookUp }))
vi.mock("../src/features/contacts/contactPay", () => ({ runContactPay: m.pay }))
vi.mock("../src/features/contacts/PayAmountForm", () => ({ PayAmountForm: () => null }))
vi.mock("../src/features/contacts/PayConfirmForm", () => ({
  PayConfirmForm: ({ onConfirm, ready }: { onConfirm: () => void; ready: boolean }) => (
    <button disabled={!ready} onClick={onConfirm}>
      Confirm
    </button>
  ),
}))

import { ContactPayScreen } from "../src/features/contacts/ContactPayScreen"

const bob = { name: "bob", tag: "bob", address: "0xb0b", addressKind: "aztec-l2" as const }

describe("Send opened from a contact's page", () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.clearAllMocks()
    m.pay.mockReturnValue(new Promise(() => {}))
    host = document.createElement("div")
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  const render = (railReady: boolean, saved: boolean) =>
    act(async () =>
      root.render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/contacts/bob/send",
              state: {
                from: "detail",
                contact: bob,
                saved,
                request: { id: "r1", tag: "bob", amount: 5 },
              },
            },
          ]}
        >
          <Routes>
            <Route path="contacts/:idOrTag" element={<Outlet context={{ railReady }} />}>
              <Route path="send" element={<ContactPayScreen mode="send" />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      ),
    )
  const confirm = () => host.querySelector("button")!

  it("opens without looking the person up, and holds Confirm until the rail check clears", async () => {
    await render(false, true)
    expect(confirm().disabled).toBe(true)
    expect(m.getEntries).not.toHaveBeenCalled()
    expect(m.lookUp).not.toHaveBeenCalled()
    await render(true, true)
    expect(confirm().disabled).toBe(false)
  })

  it.each([
    [false, true],
    [true, false],
  ])("saves the requester only when the page had not (saved: %s)", async (saved, saves) => {
    await render(true, saved)
    await act(async () => confirm().click())
    expect(m.pay.mock.calls[0][0]).toMatchObject({ saveUnsavedRequester: saves })
  })
})
