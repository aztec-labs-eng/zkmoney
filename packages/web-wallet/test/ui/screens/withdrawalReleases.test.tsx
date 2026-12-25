/**
 * Where a withdrawal's detail sheet, the withdraw status screen and a link's receipt show its
 * releases. What they say of them is `withdrawalReleases`'s, whose own tests cover it.
 */
import { act, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { mainnet } from "viem/chains"
import {
  burnSeen,
  withdrawalRecord,
  type Session,
  type WithdrawalMessage,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import type { WithdrawSent } from "@obsidion/wallet-features/flows/withdraw/withdrawTransition"
import { shortL1Addr } from "../../../src/ui/parts/format"
import { closeTestSession, defaultConfig, pageRoot, testScreenings } from "../../support/page"
import { openTestSession } from "../../support/session"
import { balancesOf } from "../../support/balances"
import { WithdrawalDetailModal } from "../../../src/ui/withdraw/WithdrawalDetailModal"
import { WithdrawFlow } from "../../../src/ui/withdraw/WithdrawFlow/WithdrawFlow"
import { ClaimProgressModal } from "../../../src/ui/paylink/ClaimProgressModal"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)
// Without motion the status screen switches views at once; jsdom never ends the ring's animation.
vi.stubGlobal("matchMedia", (media: string) => ({
  media,
  matches: media === "(prefers-reduced-motion: reduce)",
  addEventListener: () => {},
  removeEventListener: () => {},
}))

const NETWORK = "0xnet"
const NOW = 1_700_000_000_000
const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const [RECIPIENT, ELSEWHERE] = ["dd", "ee"].map(address)
const [RELEASE, OTHER_RELEASE, SENT, REVERTED] = ["4e", "6e", "5e", "7e"].map(hash)
const E18 = 10n ** 18n
/** What each message takes from the balance, its planned fee, and what its release paid, in DAI. */
const [AMOUNT, FEE, PAYOUT] = [250n, 1n, 247n]

const waiting: WithdrawalMessage = { amount: String(AMOUNT * E18), released: false }
const released = (kind: "paid" | "recovered", l1TxHash = RELEASE): WithdrawalMessage => ({
  ...waiting,
  released: true,
  outcome: {
    kind,
    beneficiary: kind === "paid" ? RECIPIENT : ELSEWHERE,
    payout: String(PAYOUT * E18),
    l1TxHash,
  },
})
const paid = released("paid")
const recovered = released("recovered", OTHER_RELEASE)
/** As the tracker leaves a release while another of the burn's is still to come. */
const unread: WithdrawalMessage = { ...waiting, released: true, outcome: { kind: "unknown" } }
const sent = (
  message: WithdrawalMessage,
  state: "pending" | "succeeded" | "failed",
  tx = SENT,
): WithdrawalMessage => ({ ...message, manualRelease: { hash: tx, state } })

const burn = (
  messages: WithdrawalMessage[],
  phase: WithdrawalRecord["phase"] = "done",
): WithdrawalRecord => {
  const count = BigInt(messages.length)
  return {
    ...withdrawalRecord({
      localId: "wdraw_1",
      recipient: RECIPIENT,
      recipientProvenance: "saved-recipient",
      amount: String(AMOUNT * count),
      rawAmount: String(AMOUNT * E18 * count),
      relayerTip: String(FEE * E18 * count),
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      phase,
      startTime: NOW - 60_000,
      phaseEnteredAt: NOW - 30_000,
      l2TxHash: hash("0a"),
    }),
    messages,
  }
}

let root: Root
let container: HTMLDivElement
let session: Session

beforeEach(async () => {
  session = openTestSession({
    // A chain with an explorer, for the links.
    config: { ...defaultConfig, l1ChainId: mainnet.id },
    wallet: { networkId: NETWORK },
    balances: balancesOf(),
  })
  await session.registrations.ready
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
})
const show = (node: ReactNode) =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <ScreeningProvider screenings={testScreenings()}>{node}</ScreeningProvider>
      </MemoryRouter>,
    ),
  )

const link = (within: ParentNode, tx: Hex) => within.querySelector(`a[href$="${tx}"]`)

describe("the detail sheet", () => {
  const open = (record: WithdrawalRecord) =>
    show(<WithdrawalDetailModal record={record} now={NOW} amount="" onClose={() => {}} />)
  const list = () => document.querySelector('[data-testid="withdrawal-releases"]')!
  const facts = () => document.querySelector(".ww-sheet__facts")!

  it("shows a burn of one what it paid, its release and the user's own tx left pending", async () => {
    await open(burn([sent(paid, "pending")]))
    expect(facts().textContent).toContain(String(PAYOUT))
    expect(link(facts(), RELEASE)).not.toBeNull()
    expect(link(facts(), SENT)).not.toBeNull()
    expect(list()).toBeNull()
  })

  it("lists the releases of a burn still at it, none of them as paid", async () => {
    await open(burn([unread, sent(waiting, "pending")], "finalizing_l1"))
    expect(list().textContent!.split(String(AMOUNT))).toHaveLength(3)
    expect(list().querySelectorAll('[data-tone="pending"]')).toHaveLength(1)
    expect(list().querySelector('[data-tone="done"]')).toBeNull()
    expect(link(list(), SENT)).not.toBeNull()
    expect(link(facts(), SENT)).toBeNull()
  })

  it("lists who took each release of a burn part of which was recovered", async () => {
    await open(burn([paid, recovered]))
    expect(link(list(), RELEASE)).not.toBeNull()
    expect(link(list(), OTHER_RELEASE)).not.toBeNull()
    expect(list().querySelectorAll('[data-tone="done"]')).toHaveLength(1)
    expect(list().textContent).toContain(shortL1Addr(ELSEWHERE))
    const planned = (AMOUNT - FEE) * 2n
    expect(facts().textContent).not.toContain(String(planned))
  })
})

describe("the withdraw status screen", () => {
  it.each([
    ["as its release is read", "finalizing_l1"],
    ["after it ended", "done"],
  ] as const)("ends on a recovery found while it is open, %s", async (_, phase) => {
    const withdrawalId = hash("1d")
    const record = burn([{ ...unread, withdrawalId }], phase)
    await session.withdrawals.create({ ...record, networkId: NETWORK })
    const plan: WithdrawSent["plan"] = {
      recipient: RECIPIENT,
      chainId: mainnet.id,
      coin: "DAI",
      amountAtomic: AMOUNT * E18,
      burnAtomic: AMOUNT * E18,
      gasAtomic: 0n,
      receivedAtomic: (AMOUNT - FEE) * E18,
      receivedDecimals: 18,
      proverTip: 0n,
      speed: "standard",
      fresh: true,
      route: {
        kind: "direct",
        quote: { relayerTip: FEE, amountOut: 0n, decimals: 18, floorAtomic: 0n, proverTip: 0n },
      },
    }
    await show(
      <WithdrawFlow
        entry={{}}
        routes={[]}
        l1ChainId={mainnet.id}
        onClose={() => {}}
        start={{
          entry: {},
          history: ["address", "amount", "review", "status"],
          sent: { plan, chain: mainnet.name, localId: record.localId },
        }}
      />,
    )
    const outcome = recovered.outcome!
    const found = { withdrawalId, outcome }
    await act(async () => {
      await session.withdrawals.apply(record.localId, {
        ...(phase === "done"
          ? { type: "messageOutcome", ...found }
          : { type: "settled", spent: [found], fields: { phase: "recovered" } }),
        ...burnSeen(record),
      })
    })
    const shown = document.querySelector("[data-active]")!
    expect(shown.querySelector('a[href="/activity"]')).not.toBeNull()
    expect(shown.textContent).not.toContain(String(AMOUNT - FEE))
  })
})

describe("a payment link's receipt", () => {
  it("links the release the visitor made of a burn of several", async () => {
    const record: WithdrawalRecord = {
      ...burn([sent(paid, "failed", REVERTED), sent(paid, "succeeded")]),
      source: "paylink",
    }
    await show(<ClaimProgressModal record={record} now={NOW} onClose={() => {}} />)
    const links = [...document.querySelectorAll("a")].map((a) => a.href)
    expect(links).toEqual([expect.stringMatching(new RegExp(`${SENT}$`))])
  })
})
