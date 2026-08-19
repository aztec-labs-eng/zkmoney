import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import type { PaymentRequest } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  TransactionCard: ({
    title,
    actions = [],
    onClick,
  }: {
    title: string
    actions?: { title: string; onClick?: () => void }[]
    onClick?: () => void
  }) => (
    <div>
      <button data-testid="activity-row" onClick={onClick}>
        {title}
      </button>
      {actions.map((action) => (
        <button key={action.title} onClick={action.onClick}>
          {action.title}
        </button>
      ))}
    </div>
  ),
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      <span>{label}</span>
      <span>{value}</span>
    </div>
  ),
  CopyableLinkRow: ({ url, onCopy }: { url: string; onCopy: () => void }) => (
    <button aria-label="Copy request link" onClick={onCopy}>
      {url}
    </button>
  ),
  GradientInitialAvatar: () => null,
  Icon: () => null,
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
  StatusPill: ({ label }: { label: string }) => <span>{label}</span>,
  TopNavIconButton: ({ onClick }: { onClick: () => void }) => (
    <button aria-label="Close" onClick={onClick} />
  ),
  avatarColors: () => ["#000", "#fff"],
}))

const { RequestLinkDetailModal } = await import("../src/features/requests/RequestLinkDetailModal")
const { RequestCard } = await import("../src/ui/screens/useActivityEntries")

const FIELD_ID = `0x${"0a".repeat(32)}`
const TOKEN_ADDRESS = `0x${"1b".repeat(32)}`
const REQUESTER_ADDRESS = `0x${"2c".repeat(32)}`
const NOW = 1_800_000_000_000

const request: PaymentRequest = {
  id: FIELD_ID,
  contactTag: "",
  amount: 1250,
  asset: "DAI",
  direction: "outgoing",
  status: "pending",
  createdAt: NOW,
  kind: "link",
  tokenAddress: TOKEN_ADDRESS,
  amountAtomic: "25000000000000000000",
  tokenDecimals: 18,
  note: "Dinner",
  expiresAt: NOW + 7 * 86_400_000,
  networkId: "0xrollup",
  requesterTag: "alice",
  requesterAddress: REQUESTER_ADDRESS,
}

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

describe("RequestLinkDetailModal", () => {
  let container: HTMLDivElement
  let root: Root
  const writeText = vi.fn(async (_text: string) => {})
  const share = vi.fn(async (_data: ShareData) => {})

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    })
    Object.defineProperty(navigator, "share", { configurable: true, value: share })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    writeText.mockClear()
    share.mockClear()
  })

  async function render() {
    await act(async () => {
      root.render(
        <RequestLinkDetailModal request={request} requesterTag="renamed" onClose={() => {}} />,
      )
    })
  }

  it("reopens a stored link request and copies its reconstructed URL", async () => {
    await render()
    const copy = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Copy link"),
    )

    await act(async () => copy?.click())

    expect(writeText).toHaveBeenCalledOnce()
    expect(writeText.mock.calls[0][0].startsWith(`${location.origin}/request#`)).toBe(true)
    expect(container.textContent).toContain("Dinner")
    expect(container.textContent).toContain("$1,250.00")
  })

  it("shares the reconstructed URL through the Web Share API", async () => {
    await render()
    const shareButton = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Share link"),
    )

    await act(async () => shareButton?.click())

    expect(share).toHaveBeenCalledWith({
      title: "Payment request",
      url: expect.stringContaining(`${location.origin}/request#`),
    })
  })

  it("shows Paid when the stored request is fulfilled", async () => {
    await act(async () => {
      root.render(
        <RequestLinkDetailModal
          request={{ ...request, status: "fulfilled" }}
          requesterTag="alice"
          onClose={() => {}}
        />,
      )
    })
    expect(container.textContent).toContain("Paid")
    expect(container.textContent).not.toContain("Pending")
    expect(container.textContent).not.toContain("Share link")
    expect(container.textContent).not.toContain("Copy link")
    expect(container.textContent).not.toContain("/request#")
    expect(container.textContent).not.toContain("cannot be shared")
    expect(container.textContent).not.toContain("Paid by")
  })

  it("shows who paid a fulfilled link when a payer is supplied", async () => {
    await act(async () => {
      root.render(
        <RequestLinkDetailModal
          request={{ ...request, status: "fulfilled" }}
          requesterTag="alice"
          payer={{ displayName: "@bob" }}
          onClose={() => {}}
        />,
      )
    })
    expect(container.textContent).toContain("Paid by")
    expect(container.textContent).toContain("@bob")
  })

  it("copies the URL when the browser has no Web Share API", async () => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined })
    await render()
    const shareButton = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Share link"),
    )

    await act(async () => shareButton?.click())

    expect(writeText).toHaveBeenCalledOnce()
    expect(writeText.mock.calls[0][0].startsWith(`${location.origin}/request#`)).toBe(true)
  })

  it("opens link-request details from the activity row without hijacking its actions", async () => {
    const onOpen = vi.fn()
    const onCancel = vi.fn()
    await act(async () => {
      root.render(
        <RequestCard
          row={{
            id: request.id,
            kind: "outgoingLink",
            counterparty: "Requested via link",
            statusLabel: "Pending",
            amount: "+$25.00",
            amountValue: 25,
            timestampMs: NOW,
            direction: "in",
          }}
          reminded={false}
          busy={false}
          onDecline={() => {}}
          onSend={() => {}}
          onCancel={onCancel}
          onRemind={() => {}}
          onOpen={onOpen}
        />,
      )
    })

    await act(async () => {
      container.querySelector<HTMLElement>("[data-testid='activity-row']")?.click()
    })
    expect(onOpen).toHaveBeenCalledOnce()

    await act(async () => {
      ;[...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Cancel")
        ?.click()
    })
    expect(onCancel).toHaveBeenCalledOnce()
    expect(onOpen).toHaveBeenCalledOnce()
  })
})
