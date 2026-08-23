/**
 * The transaction detail sheet's two layouts: plain (pill over the amount) and contact (avatar +
 * handle, Type / Note rows, "See all N transactions" only from Home / Activity). The explorer is
 * reachable through the Tx Hash row alone.
 */
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import type { ActivityRowView } from "../src/ui/screens/activityView"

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
  PrimaryGradientButton: ({ title }: { title: string }) => <button>{title}</button>,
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
  const cta = () => container.querySelector<HTMLButtonElement>(".ww-glass-pill")!

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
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

  it("plain layout: pill over the amount, four rows, Close", async () => {
    const onClose = vi.fn()
    await show(<TxDetailModal row={plain} onClose={onClose} />)

    expect(container.querySelector(".ww-bubble__pill")?.textContent).toBe("Received")
    expect(container.querySelector(".ww-tx-detail__amount")?.textContent).toBe("$100.00")
    expect(labels()).toEqual(["Date", "Amount", "Tx Hash", "Status"])
    expect(value("Amount")).toBe("$100.00")
    expect(value("Status")).toBe("Completed")
    expect(links()).toEqual([`https://l2.example/tx/${HASH}`])

    expect(cta().textContent).toBe("Close")
    await act(async () => cta().click())
    expect(onClose).toHaveBeenCalledOnce()
  })

  it("contact layout from Home: handle header, Type + Note rows, See all N", async () => {
    const open = vi.fn()
    await show(
      <TxDetailModal
        row={fromContact}
        note="Pizza dinner"
        contactChat={{ count: 3, open }}
        onClose={vi.fn()}
      />,
    )

    expect(container.querySelector("[data-testid='avatar']")?.textContent).toBe("Cypher Girl")
    expect(container.textContent).toContain("cyphergirl.zk.money")
    expect(container.querySelector(".ww-tx-detail__hero")).toBeNull()
    expect(labels()).toEqual(["Type", "Amount", "Note", "Date", "Tx Hash", "Status"])
    expect(value("Type")).toBe("Receive")
    expect(value("Note")).toBe("Pizza dinner")

    expect(cta().textContent).toBe("See all 3 transactions")
    await act(async () => cta().click())
    expect(open).toHaveBeenCalledOnce()
  })

  it("contact layout inside the chat: no Note without one, Close instead of See all", async () => {
    await show(<TxDetailModal row={{ ...fromContact, amount: "-$45.00" }} onClose={vi.fn()} />)

    expect(value("Type")).toBe("Send")
    expect(labels()).not.toContain("Note")
    expect(cta().textContent).toBe("Close")
  })

  it("shows a pending send with no hash as -- and no link", async () => {
    await show(
      <TxDetailModal
        row={{ ...plain, amount: "-$5.00", status: "pending", txHash: undefined }}
        onClose={vi.fn()}
      />,
    )

    expect(container.querySelector(".ww-bubble__pill")?.textContent).toBe("Sent")
    expect(value("Tx Hash")).toBe("--")
    expect(value("Status")).toBe("Pending")
    expect(links()).toEqual([])
  })
})
