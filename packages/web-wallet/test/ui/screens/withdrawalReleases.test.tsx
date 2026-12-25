/**
 * What a withdrawal's detail sheet and the withdraw status screen tell of its releases: a figure is
 * the recipient's only where the record says they were paid it.
 */
import { act, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { mainnet } from "viem/chains"
import { displayTokenSymbol } from "@obsidion/core/constants"
import {
  withdrawalRecord,
  type MessageOutcome,
  type Session,
  type WithdrawalMessage,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { ScreeningProvider } from "@obsidion/front-core/react"
import type { WithdrawSent } from "@obsidion/wallet-features/flows/withdraw/withdrawTransition"
import sheetCopy from "@obsidion/wallet-features/withdraw/WithdrawalDetailModal.copy"
import flowCopy from "@obsidion/wallet-features/withdraw/WithdrawFlow/WithdrawFlow.copy"
import sendCopy from "@obsidion/wallet-features/deposit/sendFromWallet.copy"
import { fmt } from "../../../src/lib/fmt"
import { shortAddr } from "../../../src/ui/parts/format"
import { closeTestSession, defaultConfig, pageRoot, testScreenings } from "../../support/page"
import { openTestSession } from "../../support/session"
import { balancesOf } from "../../support/balances"
import { WithdrawalDetailModal } from "../../../src/ui/withdraw/WithdrawalDetailModal"
import { WithdrawFlow } from "../../../src/ui/withdraw/WithdrawFlow/WithdrawFlow"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const NETWORK = "0xnet"
const NOW = 1_700_000_000_000
const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const [RECIPIENT, ELSEWHERE] = ["dd", "ee"].map(address)
const [RELEASE, OTHER_RELEASE, SENT] = ["4e", "6e", "5e"].map(hash)
const E18 = 10n ** 18n
/** What each message takes from the balance, its planned fee, and what its release paid, in DAI. */
const [AMOUNT, FEE, PAYOUT] = [250n, 1n, 247n]
const dai = (figure: bigint) => `${figure} ${displayTokenSymbol("DAI")}`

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
const [paid, paidToo, recovered] = [
  released("paid"),
  released("paid", OTHER_RELEASE),
  released("recovered", OTHER_RELEASE),
]
const unread = (outcome?: MessageOutcome): WithdrawalMessage => ({
  ...waiting,
  released: true,
  outcome,
})
/** A release an older build stored: what it summed the payout to, with no outcome. */
const summed = unread({ kind: "unknown", payout: String(PAYOUT * E18) })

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
/** What `count` messages were planned to pay, and what they paid. */
const planned = (count: bigint) => dai((AMOUNT - FEE) * count)
const received = (count: bigint) => dai(PAYOUT * count)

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

describe("the detail sheet", () => {
  const open = (record: WithdrawalRecord) =>
    show(<WithdrawalDetailModal record={record} now={NOW} amount="" onClose={() => {}} />)
  const list = () => document.querySelector('[data-testid="withdrawal-releases"]')
  /** The figure beside `label`, off the sheet's own facts. */
  const fact = (label: string) =>
    [...document.querySelectorAll(".ww-sheet__fact")]
      .find((row) => row.querySelector("span")?.textContent === label)
      ?.querySelector("b, a")
      ?.textContent?.trim()

  it.each([
    ["one", [paid]],
    ["one, stored by an older build,", [summed]],
    ["several", [paid, paidToo]],
  ])("names what the recipient received where the releases of %s say so", async (_, messages) => {
    await open(burn(messages))
    expect(fact(sheetCopy.recipientReceived)).toBe(received(BigInt(messages.length)))
    expect(fact(sheetCopy.recipientReceives)).toBeUndefined()
  })

  it.each<[string, WithdrawalMessage[]]>([
    ["nobody read its release", [unread()]],
    ["one of several was not read", [paid, unread()]],
    ["one of several has a payout with no outcome", [paid, summed]],
  ])("names only the planned net, not as received, where %s", async (_, messages) => {
    await open(burn(messages))
    expect(fact(sheetCopy.recipientReceived)).toBeUndefined()
    expect(fact(sheetCopy.recipientReceives)).toBe(planned(BigInt(messages.length)))
  })

  it("names no net where a release was recovered, and who took each release", async () => {
    await open(burn([paid, recovered]))
    expect(fact(sheetCopy.recipientReceived)).toBeUndefined()
    expect(fact(sheetCopy.recipientReceives)).toBeUndefined()
    expect(list()!.textContent).toContain(sheetCopy.facts.recoveredTo)
    for (const { outcome } of [paid, recovered])
      expect(list()!.querySelector(`a[href$="${outcome!.l1TxHash}"]`)).not.toBeNull()
  })

  it("lists a burn every release of which was recovered, which names no one address", async () => {
    await open(burn([released("recovered"), recovered], "recovered"))
    expect(list()!.textContent).toContain(received(1n))
    expect(fact(sheetCopy.recipientReceived)).toBeUndefined()
  })

  it("lists the releases of a burn still at it", async () => {
    await open(burn([paid, waiting, waiting], "finalizing_l1"))
    expect(list()!.textContent!.split(received(1n))).toHaveLength(2)
    expect(list()!.textContent!.split(dai(AMOUNT))).toHaveLength(4)
  })

  it("lists nothing for a burn of one", async () => {
    await open(burn([paid]))
    expect(list()).toBeNull()
  })

  it.each<[string, WithdrawalMessage[]]>([
    ["one", [waiting]],
    ["several", [waiting, waiting]],
  ])(
    "links a pending release of a burn of %s, and tells the wait as before it",
    async (_, rest) => {
      const [first, ...others] = rest
      await open(burn(rest, "finalizing_l1"))
      const status = fact(sheetCopy.facts.status)
      const pending = { ...first, manualRelease: { hash: SENT, state: "pending" as const } }
      await open(burn([pending, ...others], "finalizing_l1"))
      expect(document.querySelector(`a[href$="${SENT}"]`)?.textContent).toContain(shortAddr(SENT))
      expect(fact(sheetCopy.facts.status)).toBe(status)
    },
  )
})

describe("the withdraw status screen", () => {
  const CHAIN = "Ethereum"
  const NAME = "Rainbow"
  const plan = (count: bigint): WithdrawSent["plan"] => ({
    recipient: RECIPIENT,
    name: NAME,
    chainId: mainnet.id,
    coin: "DAI",
    amountAtomic: AMOUNT * E18 * count,
    burnAtomic: AMOUNT * E18 * count,
    gasAtomic: 0n,
    receivedAtomic: (AMOUNT - FEE) * E18 * count,
    receivedDecimals: 18,
    proverTip: 0n,
    speed: "standard",
    fresh: true,
    route: {
      kind: "direct",
      quote: { relayerTip: FEE, amountOut: 0n, decimals: 18, floorAtomic: 0n, proverTip: 0n },
    },
  })
  const open = async (record: WithdrawalRecord) => {
    await session.withdrawals.create({ ...record, networkId: NETWORK })
    const sent = { plan: plan(BigInt(record.messages.length)), chain: CHAIN, localId: "wdraw_1" }
    await show(
      <WithdrawFlow
        entry={{}}
        routes={[]}
        l1ChainId={mainnet.id}
        onClose={() => {}}
        start={{ entry: {}, history: ["address", "amount", "review", "status"], sent }}
      />,
    )
  }
  const shown = () => document.querySelector("[data-active]")!.textContent!
  const reaches = (amount: string) => fmt(flowCopy.done.body, { amount, name: NAME, chain: CHAIN })

  it.each([
    ["one", [paid]],
    ["one, stored by an older build,", [summed]],
    ["several", [paid, paidToo]],
  ])("names what the releases of %s paid", async (_, messages) => {
    await open(burn(messages))
    expect(shown()).toContain(reaches(received(BigInt(messages.length))))
  })

  it.each<[string, WithdrawalMessage[]]>([
    ["nobody read its release", [unread()]],
    ["one of several was not read", [paid, unread()]],
    ["one of several has a payout with no outcome", [paid, summed]],
  ])("names the quote as an estimate where %s", async (_, messages) => {
    await open(burn(messages))
    const quote = planned(BigInt(messages.length))
    expect(shown()).toContain(reaches(fmt(sendCopy.arrived.approx, { amount: quote })))
  })

  it.each<["part" | "all", WithdrawalMessage[], WithdrawalRecord["phase"]]>([
    ["part", [paid, recovered], "done"],
    ["all", [recovered], "recovered"],
    ["all", [released("recovered"), recovered], "recovered"],
  ])("names no amount where %s of it was recovered", async (share, messages, phase) => {
    await open(burn(messages, phase))
    expect(shown()).toContain(flowCopy.done.recovered[share])
    expect(shown()).not.toContain(planned(BigInt(messages.length)))
  })
})
