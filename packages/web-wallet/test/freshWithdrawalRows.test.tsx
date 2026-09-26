/**
 * A fresh-address withdrawal is two burns sharing a group id. The feed shows them as one row with
 * the worst leg's status and the total burned, its detail lists both legs, and a gas leg on chain
 * without a mined funds leg offers to send the funds again under the same group.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits, type Hex } from "viem"
import type { WithdrawalGroupLeg, WithdrawalPhase, WithdrawalRecord } from "@obsidion/front-core"

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111, network: "testnet", nodeUrl: "http://node.invalid" }),
}))
vi.mock("../src/lib/explorer", () => ({
  l1TxUrl: () => null,
  l1AddressUrl: () => null,
  l2TxUrl: () => undefined,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({}),
  useAssetContext: () => ({}),
  useContactsDirectory: () => ({ contacts: [] }),
  useSyncCatchingUp: () => false,
  RequestStorage: { get: () => ({ list: async () => [], subscribe: () => () => {} }) },
}))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  ActivityListRow: (p: {
    counterparty: string
    counterpartyBadge?: string
    amount: string
    statusLabel?: string
    timestamp: string
    actions?: { title: string; onClick?: () => void }[]
    onClick?: () => void
  }) => (
    <div data-testid="row">
      <p data-testid="row-text" data-time={p.timestamp} onClick={p.onClick}>
        {[p.counterparty, p.counterpartyBadge, p.amount, p.statusLabel].filter(Boolean).join(" | ")}
      </p>
      {p.actions?.map((a) => (
        <button key={a.title} data-testid="row-action" onClick={a.onClick}>
          {a.title}
        </button>
      ))}
    </div>
  ),
  // The glass buttons need optics jsdom cannot render; these tests are about what they say.
  PrimaryGradientButton: ({ title, onClick }: { title: string; onClick?: () => void }) => (
    <button onClick={onClick}>{title}</button>
  ),
  TopNavIconButton: () => null,
}))
vi.mock("../src/features/withdraw/WithdrawFreshModal", () => ({
  WithdrawFreshModal: (p: {
    recipient: string
    walletName?: string
    resume?: { groupId: Hex; fundsDisplay?: string }
  }) => (
    <p
      data-testid="fresh-modal"
      data-group={p.resume?.groupId}
      data-funds={p.resume?.fundsDisplay ?? ""}
      data-name={p.walletName ?? ""}
    >
      {p.recipient}
    </p>
  ),
}))
vi.mock("../src/features/paylink/usePaylinkDeps", () => ({ usePaylinkDeps: () => undefined }))
vi.mock("../src/features/paylink/chainTime", () => ({ usePolledChainSeconds: () => undefined }))
vi.mock("../src/features/onboarding/useRegistrationDepositEntry", () => ({
  registrationTagForSipa: () => undefined,
  useRegistrationDepositEntry: () => null,
}))
vi.mock("../src/features/withdraw/withdrawFunnel", () => ({ reportWithdrawFunnel: () => {} }))

const { useActivityEntries } = await import("../src/ui/screens/useActivityEntries")
const { getWithdrawalStore } = await import("../src/features/withdraw/withdrawGateway")

const RECIPIENT = `0x${"aa".repeat(20)}` as const
const GROUP = `0x${"c1".repeat(16)}` as Hex
const withdrawals = getWithdrawalStore()

/** One burn of the group: 5.35 of gas or 100.5 of funds, so the pair sums to 105.85. */
function leg(
  which: WithdrawalGroupLeg,
  phase: WithdrawalPhase,
  patch: Partial<WithdrawalRecord> = {},
): WithdrawalRecord {
  const amount = which === "gas" ? "5.35" : "100.5"
  const l2TxHash = `0x${(which === "gas" ? "b0" : "b1").repeat(32)}` as Hex
  return {
    localId: `w_${which}`,
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    recipientAlias: "Ghost",
    amount,
    rawAmount: parseUnits(amount, 18).toString(),
    relayerTip: (10n ** 17n).toString(),
    fpcFundingCut: (5n * 10n ** 16n).toString(),
    tokenSymbol: "DAI",
    swapOutput: which === "gas" ? "ETH" : "USDC",
    phase,
    startTime: which === "gas" ? 1_000 : 2_000,
    // A post-mine leg is delayed by its phase clock; fresh unless a test backdates it.
    phaseEnteredAt: Date.now(),
    l2TxHash: phase === "submitting" ? undefined : l2TxHash,
    groupId: GROUP,
    groupLeg: which,
    ...patch,
  }
}

/** A swap leg whose escrow args rebuild, so its recovery can be offered. */
const escrowed: Partial<WithdrawalRecord> = {
  swapEscrow: `0x${"e5".repeat(20)}`,
  swapEscrowFactory: `0x${"fa".repeat(20)}`,
  swapNonce: `0x${"01".repeat(32)}`,
  swapRecoveryCommitment: `0x${"02".repeat(32)}`,
  swapRelayerTip: (10n ** 16n).toString(),
}

function Feed() {
  const { entries, detailModals } = useActivityEntries()
  return (
    <>
      {entries.map((e) => (
        <div key={e.id} data-testid="entry" data-pending={String(e.pending)}>
          {e.node}
        </div>
      ))}
      {detailModals}
    </>
  )
}

let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  await withdrawals.clearAll()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })

async function render(): Promise<string[]> {
  await act(async () => {
    root.render(
      <MemoryRouter>
        <Feed />
      </MemoryRouter>,
    )
  })
  await settle()
  return rows()
}

const rows = () =>
  [...container.querySelectorAll('[data-testid="row-text"]')].map((r) => r.textContent ?? "")
const actions = () =>
  [...container.querySelectorAll('[data-testid="row-action"]')].map((b) => b.textContent)
const pending = () =>
  [...container.querySelectorAll('[data-testid="entry"]')].map((e) =>
    e.getAttribute("data-pending"),
  )
const button = (title: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === title)
const click = (el: Element | undefined) =>
  act(async () => {
    ;(el as HTMLElement).click()
  })
const freshModal = () => container.querySelector<HTMLElement>('[data-testid="fresh-modal"]')

describe("fresh withdrawal rows", () => {
  it("shows two legs as one row: the badge, the summed figure, the worst status", async () => {
    await withdrawals.create(leg("gas", "done", { endTime: 3_000 }))
    await withdrawals.create(leg("funds", "swapping"))
    expect(await render()).toEqual(["Ghost | Fresh address | -$105.85 | Swapping"])
    expect(pending()).toEqual(["true"])
  })

  it("shows a done pair with no status and not pending", async () => {
    await withdrawals.create(leg("gas", "done", { endTime: 3_000 }))
    await withdrawals.create(leg("funds", "done", { endTime: 4_000 }))
    expect(await render()).toEqual(["Ghost | Fresh address | -$105.85"])
    expect(pending()).toEqual(["false"])
    expect(actions()).toEqual([])
  })

  it("offers to send the remaining funds once the gas leg is mined alone", async () => {
    await withdrawals.create(leg("gas", "l2_mined"))
    await render()
    expect(actions()).toEqual(["Send remaining funds"])
    await click(button("Send remaining funds"))
    const modal = freshModal()!
    expect(modal.textContent).toBe(RECIPIENT)
    expect(modal.getAttribute("data-group")).toBe(GROUP)
    expect(modal.getAttribute("data-name")).toBe("Ghost")
    expect(modal.getAttribute("data-funds")).toBe("")
  })

  it("sends a failed funds leg again without prefilling its burn amount", async () => {
    await withdrawals.create(leg("gas", "done", { endTime: 3_000 }))
    await withdrawals.create(leg("funds", "failed", { error: "Proving failed" }))
    expect(await render()).toEqual(["Ghost | Fresh address | -$105.85 | Failed"])
    await click(button("Send remaining funds"))
    expect(freshModal()?.getAttribute("data-funds")).toBe("")
  })

  it("puts a delayed leg's re-check before the funds offer and says so in the subline", async () => {
    await withdrawals.create(leg("gas", "l2_mined", { phaseEnteredAt: 0 }))
    await render()
    expect(actions()).toEqual(["Check again", "Send remaining funds"])
    expect(container.querySelector('[data-testid="row-text"]')?.getAttribute("data-time")).toBe(
      "Taking longer than usual",
    )
  })

  it("offers nothing while the gas leg is still submitting", async () => {
    await withdrawals.create(leg("gas", "submitting"))
    expect(await render()).toEqual(["Ghost | Fresh address | -$5.35 | Pending"])
    expect(actions()).toEqual([])
  })

  it("surfaces a recoverable leg's swap exit as the row action", async () => {
    await withdrawals.create(leg("gas", "done", { endTime: 3_000 }))
    await withdrawals.create(leg("funds", "recoverable", escrowed))
    expect(await render()).toEqual(["Ghost | Fresh address | -$105.85 | Needs recovery"])
    expect(actions()).toEqual(["Recover"])
  })

  it("lists both legs in the group detail", async () => {
    await withdrawals.create(leg("gas", "done", { endTime: 3_000 }))
    await withdrawals.create(leg("funds", "failed", { error: "Proving failed" }))
    await render()
    await click(container.querySelector('[data-testid="row-text"]')!)
    const legs = [...container.querySelectorAll("[data-leg]")]
    expect(legs.map((l) => l.getAttribute("data-leg"))).toEqual(["gas", "funds"])
    expect(legs[0].textContent).toContain("Gas (ETH)")
    expect(legs[0].textContent).toContain("-$5.35")
    expect(legs[0].textContent).toContain("Paid")
    expect(legs[1].textContent).toContain("Funds (USDC)")
    expect(legs[1].textContent).toContain("-$100.5")
    expect(legs[1].textContent).toContain("Proving failed")
    const sheet = legs[0].closest("dialog")!
    expect(
      [...sheet.querySelectorAll("button")].some((b) => b.textContent === "Send remaining funds"),
    ).toBe(true)
  })

  it("still renders an ungrouped withdrawal as the plain row", async () => {
    await withdrawals.create({
      ...leg("gas", "l2_mined"),
      localId: "w_plain",
      groupId: undefined,
      groupLeg: undefined,
      swapOutput: undefined,
    })
    expect(await render()).toEqual(["Ghost | Withdrawal | -5.35 DAI | Releasing"])
  })
})
