/**
 * ContactPayScreen's success exit (`finish`): entered from the contact detail
 * (router state `from: "detail"`) it pops, otherwise it replaces onto the contact
 * record — so the next back reaches the true origin, not the finished flow.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const navigate = vi.fn()

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAccountContext: () => ({ obsidionAccount: {} }),
  useAssetContext: () => ({ tokenService: {}, teeSigner: {} }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
  useBalance: () => ({ boldAsset: { balance: 100 }, boldBalance: "100.00", assetsLoaded: true }),
  ContactStorage: {
    get: () => ({
      getEntries: async () => [{ tag: "alice", name: "Alice", address: `0x${"11".repeat(32)}` }],
    }),
  },
}))
vi.mock("../src/features/contacts/contactPay", () => ({
  sendToContact: vi.fn(async () => ({ txHash: "0xfeed" })),
  requestFromContact: vi.fn(),
}))
vi.mock("../src/features/contacts/requestActions", () => ({ fulfillRequestById: vi.fn() }))
vi.mock("../src/features/contacts/registryResolution", () => ({ resolveTagForCommit: vi.fn() }))
vi.mock("../src/features/contacts/useInlineContactSearch", () => ({ addContact: vi.fn() }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadOnboardedIdentity: () => ({ handle: "me" }),
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
  amountBucket: () => "under_50",
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("@obsidion/web-ds", () => ({
  AmountChipRow: () => null,
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ConfirmationSheetDetailRow: () => null,
  DoubleCheckIcon: () => null,
  Icon: () => null,
  Spinner: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  ScreenNavBar: () => null,
  TextField: ({ onChange, value }: { onChange: (v: string) => void; value?: string }) => (
    <input value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
  ),
}))

const { ContactPayScreen } = await import("../src/features/contacts/ContactPayScreen")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

function typeInto(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

function button(container: HTMLDivElement, title: string) {
  const b = Array.from(container.querySelectorAll("button")).find((el) => el.textContent === title)
  expect(b, `button "${title}"`).toBeTruthy()
  return b!
}

describe("ContactPayScreen finish()", () => {
  let container: HTMLDivElement
  let root: Root

  const mount = async (state?: { from: "detail" }) => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[{ pathname: "/contacts/alice/send", state }]}>
          <Routes>
            <Route path="/contacts/:idOrTag/send" element={<ContactPayScreen mode="send" />} />
          </Routes>
        </MemoryRouter>,
      )
    })
    // Let ContactStorage.getEntries resolve so the amount field mounts.
    await act(async () => {
      await Promise.resolve()
    })
  }

  const sendThroughToDone = async () => {
    await act(async () => {
      typeInto(container.querySelector("input") as HTMLInputElement, "5")
    })
    await act(async () => {
      button(container, "Continue").click()
    })
    await act(async () => {
      button(container, "Send").click()
    })
    navigate.mockClear() // only finish()'s navigation is under test
    await act(async () => {
      button(container, "Done").click()
    })
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    navigate.mockClear()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("replaces onto the contact record so back reaches the origin", async () => {
    await mount()
    await sendThroughToDone()
    expect(navigate).toHaveBeenCalledWith("/contacts/alice", { replace: true })
  })

  it("pops when entered from the contact detail (no duplicate entry)", async () => {
    await mount({ from: "detail" })
    await sendThroughToDone()
    expect(navigate).toHaveBeenCalledWith(-1)
  })
})
