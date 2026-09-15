/**
 * The transaction detail sheet: chrome header, Type / Amount / Note / Date / Tx Hash / Status card,
 * and the "See all transactions" jump to the counterparty's chat (hidden inside that chat and on
 * pending rows). The explorer is reachable through the Tx Hash row alone.
 */
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import type { ActivityRowView } from "../src/ui/screens/activityView"

const h = vi.hoisted(() => ({
  pathname: "/",
  navigate: vi.fn(),
  operation: { phase: "unknown", cancelled: false } as { phase: string; cancelled: boolean },
  requestCancel: vi.fn(),
}))

vi.mock("../src/features/operationCancel", () => ({
  useOperationStatus: () => h.operation,
  requestOperationCancel: h.requestCancel,
}))
vi.mock("../src/features/paylink/chainTime", () => ({ usePolledChainSeconds: () => undefined }))
vi.mock("../src/features/notifications/PaylinkClaimMount", () => ({
  recheckPaylinkClaim: () => Promise.resolve(),
}))

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111, network: "testnet", nodeUrl: "http://node.invalid" }),
}))
vi.mock("../src/lib/explorer", () => ({
  l1TxUrl: () => null,
  l1AddressUrl: () => null,
  l2TxUrl: (_n: string, _u: string, hash: string) => `https://l2.example/tx/${hash}`,
}))
vi.mock("../src/features/paylink/sponsoredPaylink", () => ({ viewLink: vi.fn() }))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => undefined }))
vi.mock("react-router-dom", () => ({
  useNavigate: () => h.navigate,
  useLocation: () => ({ pathname: h.pathname }),
}))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div data-testid="row">
      <span data-testid="label">{label}</span>
      <span data-testid="value">{value}</span>
    </div>
  ),
  CopyableLinkRow: () => null,
  GradientInitialAvatar: ({ name }: { name: string }) => <span data-testid="avatar">{name}</span>,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  IconCircle: () => null,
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
  Spinner: () => <i data-icon="spinner" />,
  StatusBadge: ({ label }: { label: string }) => <span data-testid="status-badge">{label}</span>,
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
  avatarColors: () => ["#000", "#fff"],
}))

const { TxDetailModal } = await import("../src/ui/screens/TxDetailModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const HASH = `0x${"93".repeat(32)}`

const plain: ActivityRowView = {
  id: HASH,
  counterparty: "Private Money",
  timestamp: "1 May, 12:00",
  timestampMs: Date.UTC(2026, 4, 1, 12, 0),
  amount: "+$100.00",
  status: "success",
  txHash: HASH,
}

const fromContact: ActivityRowView = {
  ...plain,
  counterparty: "Cypher Girl",
  contact: {
    id: "c_1",
    name: "Cypher Girl",
    tag: "cyphergirl",
    address: `0x${"aa".repeat(32)}`,
    addressKind: "aztec-l2",
  },
  amount: "+$45.00",
}

describe("TxDetailModal", () => {
  let container: HTMLDivElement
  let root: Root

  const labels = () =>
    Array.from(container.querySelectorAll("[data-testid='label']")).map((el) => el.textContent)
  const value = (label: string) =>
    Array.from(container.querySelectorAll("[data-testid='row']"))
      .find((row) => row.querySelector("[data-testid='label']")?.textContent === label)
      ?.querySelector("[data-testid='value']")?.textContent
  const links = () => Array.from(container.querySelectorAll("a")).map((a) => a.href)
  const seeAll = () => container.querySelector<HTMLButtonElement>(".ww-txd__all")

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    h.pathname = "/"
    h.navigate.mockReset()
    h.requestCancel.mockReset()
    h.operation = { phase: "unknown", cancelled: false }
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  const show = (node: React.ReactElement) =>
    act(async () => {
      root.render(node)
    })

  it("plain receive: Received header, five rows, dialog with a working close", async () => {
    const onClose = vi.fn()
    await show(<TxDetailModal row={plain} onClose={onClose} />)

    expect(container.querySelector(".ww-pay__title")?.textContent).toBe("Received")
    expect(container.querySelector(".ww-pay__handle")?.textContent).toBe("Private Money")
    expect(labels()).toEqual(["Type", "Amount", "Date", "Tx Hash", "Status"])
    expect(value("Type")).toBe("Receive")
    expect(value("Amount")).toBe("$100.00")
    expect(value("Status")).toBe("Completed")
    expect(links()).toEqual([`https://l2.example/tx/${HASH}`])
    expect(seeAll()).toBeNull()

    const dialog = container.querySelector("[role='dialog']")
    expect(dialog?.getAttribute("aria-label")).toBe("Received $100.00")
    await act(async () =>
      container.querySelector<HTMLButtonElement>("[aria-label='Close']")!.click(),
    )
    expect(onClose).toHaveBeenCalledOnce()
  })

  it("contact row from Home: handle subtitle, Note override, See all jumps to the chat", async () => {
    const onClose = vi.fn()
    await show(<TxDetailModal row={fromContact} note="Pizza dinner" onClose={onClose} />)

    expect(container.querySelector("[data-testid='avatar']")?.textContent).toBe("Cypher Girl")
    expect(container.querySelector(".ww-pay__handle")?.textContent).toBe("cyphergirl.zk.money")
    expect(labels()).toEqual(["Type", "Amount", "Note", "Date", "Tx Hash", "Status"])
    expect(value("Note")).toBe("Pizza dinner")

    expect(seeAll()?.textContent).toBe("See all transactions")
    await act(async () => seeAll()!.click())
    expect(onClose).toHaveBeenCalledOnce()
    expect(h.navigate).toHaveBeenCalledWith("/contacts/c_1")
  })

  it("inside that contact's chat: the row's own note, no See all", async () => {
    h.pathname = "/contacts/c_1"
    await show(
      <TxDetailModal row={{ ...fromContact, amount: "-$45.00", note: "Rent" }} onClose={vi.fn()} />,
    )

    expect(value("Type")).toBe("Send")
    expect(value("Note")).toBe("Rent")
    expect(seeAll()).toBeNull()
  })

  it("failed send: titled by the action, never as sent", async () => {
    await show(
      <TxDetailModal
        row={{ ...fromContact, amount: "-$5.00", status: "failed", txHash: undefined }}
        onClose={vi.fn()}
      />,
    )

    expect(container.querySelector(".ww-pay__title")?.textContent).toBe("Send")
    expect(value("Status")).toBe("Failed")
  })

  it("a send cancelled after signing reads Cancelled", async () => {
    await show(
      <TxDetailModal
        row={{
          ...fromContact,
          amount: "-$5.00",
          status: "failed",
          failedAs: "cancelled",
          txHash: undefined,
        }}
        onClose={vi.fn()}
      />,
    )
    expect(value("Status")).toBe("Cancelled")
  })

  it("a send that may have been sent reads Unconfirmed and says why", async () => {
    const reason = "This transaction may have been sent, but it couldn't be confirmed."
    await show(
      <TxDetailModal
        row={{
          ...fromContact,
          amount: "-$5.00",
          status: "failed",
          failedAs: "unconfirmed",
          error: reason,
        }}
        onClose={vi.fn()}
      />,
    )
    expect(value("Status")).toBe("Unconfirmed")
    expect(value("Reason")).toBe(reason)
    expect(container.querySelector(".ww-pay__title")?.textContent).toBe("Send")
  })

  it("a cancelled creator paylink reads Cancelled over its link status", async () => {
    await show(
      <TxDetailModal
        row={{
          ...plain,
          counterparty: "Sent via paylink",
          amount: "-$25.00",
          status: "failed",
          failedAs: "cancelled",
          txHash: undefined,
          paylink: "https://wallet/link#frag",
          paylinkStatus: "awaitingClaim",
        }}
        onClose={vi.fn()}
      />,
    )
    expect(value("Status")).toBe("Cancelled")
  })

  it("pending send: -- date and hash, Sending badge, no See all", async () => {
    await show(
      <TxDetailModal
        row={{ ...fromContact, amount: "-$5.00", status: "pending", txHash: undefined }}
        onClose={vi.fn()}
      />,
    )

    expect(container.querySelector(".ww-pay__title")?.textContent).toBe("Send")
    expect(value("Date")).toBe("--")
    expect(value("Tx Hash")).toBe("--")
    expect(value("Status")).toBe("Sending")
    expect(links()).toEqual([])
    expect(seeAll()).toBeNull()
  })

  it("pending creator paylink: the link is copyable and the sheet says the proof still runs here", async () => {
    const paylink = "https://wallet/link#frag"
    const pendingLink: ActivityRowView = {
      ...plain,
      id: "queue-1",
      counterparty: "Sent via paylink",
      amount: "-$25.00",
      status: "pending",
      txHash: undefined,
      paylink,
      paylinkStatus: "awaitingClaim",
    }
    await show(<TxDetailModal row={pendingLink} onClose={vi.fn()} />)

    const live = container.querySelector(".ww-txd__notice--live")
    expect(live?.textContent).toContain("keep the tab open")
    expect(container.textContent).toContain("Copy paylink")
    expect(value("Status")).toBe("Pending")

    // Landed: the notice leaves with the pending state.
    await show(
      <TxDetailModal row={{ ...pendingLink, status: "success", txHash: HASH }} onClose={vi.fn()} />,
    )
    expect(container.querySelector(".ww-txd__notice--live")).toBeNull()
  })

  describe("cancelling a link that is not on chain yet", () => {
    const paylink = "https://wallet/link#frag"
    const creatorRow = (over: Partial<ActivityRowView> = {}): ActivityRowView => ({
      ...plain,
      counterparty: "Payment link",
      amount: "-$25.00",
      status: "pending",
      txHash: undefined,
      operationId: "op_1",
      paylink,
      paylinkStatus: "awaitingClaim",
      // Only its presence matters here; the refund gate reads it once the row has settled.
      paylinkRow: { untilClaimable: 9_999_999_999 } as ActivityRowView["paylinkRow"],
      ...over,
    })

    const cancelBtn = () =>
      Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.startsWith("Cancel paylink"),
      )

    it("offers the off-chain cancel while the create is still running", async () => {
      h.operation = { phase: "running", cancelled: false }
      const onClose = vi.fn()
      await show(<TxDetailModal row={creatorRow()} onClose={onClose} />)

      const btn = cancelBtn()
      expect(btn?.disabled).toBe(false)
      await act(async () => btn!.click())

      const req = h.requestCancel.mock.calls[0][0]
      expect(req).toMatchObject({ operationId: "op_1", noun: "paylink" })
      // Asking is not accepting: dismissing the question has to leave the sheet where it was.
      expect(onClose).not.toHaveBeenCalled()
      req.onAccepted()
      expect(onClose).toHaveBeenCalled()
    })

    it("reads Cancelling while the accepted cancel finishes its proof", async () => {
      h.operation = { phase: "running", cancelled: true }
      await show(<TxDetailModal row={creatorRow()} onClose={vi.fn()} />)

      expect(container.textContent).toContain("Cancelling…")
      expect(cancelBtn()).toBeUndefined()
    })

    it("disables the cancel with a visible reason once it is sending", async () => {
      h.operation = { phase: "sending", cancelled: false }
      await show(<TxDetailModal row={creatorRow()} onClose={vi.fn()} />)

      expect(cancelBtn()?.disabled).toBe(true)
      expect(container.querySelector(".ww-txd__wait")?.textContent).toContain(
        "until we know whether it went through",
      )
    })

    it("does the same for a row reloaded away from its operation, and drops the tab notice", async () => {
      await show(<TxDetailModal row={creatorRow()} onClose={vi.fn()} />)

      expect(cancelBtn()?.disabled).toBe(true)
      expect(container.querySelector(".ww-txd__wait")).not.toBeNull()
      // The proof is gone with the old tab; telling the user to keep this one open is a lie.
      expect(container.querySelector(".ww-txd__notice--live")).toBeNull()
    })

    it("explains a possibly-sent create instead of showing nothing", async () => {
      await show(
        <TxDetailModal
          row={creatorRow({ status: "failed", failedAs: "unconfirmed", txHash: HASH })}
          onClose={vi.fn()}
        />,
      )

      expect(cancelBtn()?.disabled).toBe(true)
      expect(container.querySelector(".ww-txd__wait")).not.toBeNull()
    })

    it("promises nothing for a create whose proof failed outright", async () => {
      await show(<TxDetailModal row={creatorRow({ status: "failed" })} onClose={vi.fn()} />)

      expect(cancelBtn()).toBeUndefined()
      expect(container.querySelector(".ww-txd__wait")).toBeNull()
    })

    it("still offers the off-chain cancel when the chain tip has not been read", async () => {
      // usePolledChainSeconds is stubbed to undefined throughout: the refund picker would withhold
      // every action here, which is why this window is decided off the row instead.
      h.operation = { phase: "pending", cancelled: false }
      await show(<TxDetailModal row={creatorRow()} onClose={vi.fn()} />)

      expect(cancelBtn()?.disabled).toBe(false)
    })
  })
})
