/**
 * The exits the activity host opens for a withdrawal of several messages: each opens on one that L1
 * reads unspent, and one that would not go out leaves the next opening to another.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import {
  withdrawalRecord,
  type Session,
  type WithdrawalBurnFields,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/withdraw/WithdrawalExitModal.copy"
import sheetCopy from "@obsidion/wallet-features/withdraw/ManualExitSheet.copy"
import recoveryCopy from "@obsidion/wallet-features/withdraw/withdrawalRecovery.copy"
import { errorMessage } from "../../../src/errors/catalog"
import type { ErrorModalPayload } from "../../../src/errors/errorModal"
import { onReported } from "../../support/errors"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession, pageRoot } from "../../support/page"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { openTestSession } = await import("../../support/session")
const { ActivityDetailHost, useActivityHost } = await import(
  "../../../src/ui/activity/ActivityDetailHost/ActivityDetailHost"
)

const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex
const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const [FIRST, SECOND] = [
  { withdrawalId: hash("1d"), amount: "125", released: false },
  { withdrawalId: hash("2d"), amount: "85", released: false },
]
const BURN: WithdrawalBurnFields = {
  localId: "wdraw_1",
  recipient: address("dd"),
  recipientProvenance: "saved-recipient",
  amount: String(Number(FIRST.amount) + Number(SECOND.amount)),
  tokenSymbol: "DAI",
  tokenDecimals: 0,
  phase: "finalizing_l1",
  startTime: 1_000,
  l2TxHash: hash("0a"),
  deployment: { portal: address("cc"), l2Token: hash("0b"), executor: address("e1") },
}
const record: WithdrawalRecord = { ...withdrawalRecord(BURN), messages: [FIRST, SECOND] }
/** Another withdrawal, of one message. */
const other = withdrawalRecord({ ...BURN, localId: "wdraw_2", l2TxHash: hash("0c"), amount: "7" })

let root: Root
let container: HTMLDivElement
let session: Session
let host: ReturnType<typeof useActivityHost>
let errors: ErrorModalPayload[]
let unsubscribe: () => void
/** What L1 reads spent, and when it answers for several IDs at once and for one. */
let l1: { spent: Set<Hex>; answers: () => Promise<void>; answersOne: () => Promise<void> }

function Row() {
  host = useActivityHost()
  return null
}

beforeEach(async () => {
  l1 = { spent: new Set(), answers: async () => {}, answersOne: async () => {} }
  // The launcher's helper page submits, so no wallet connects. The node answers nothing, so no
  // release can be built.
  vi.stubGlobal("__ZKMONEY_DESKTOP_BRIDGE__", { l1SubmitPath: "/l1-submit" })
  session = openTestSession({
    wallet: { networkId: "0xnet", node: {} },
    account: { getAddress: () => ({}) },
    teeSigner: {},
  })
  assignReads(session.page.chain as never, {
    portalDomain: async () => ({}),
    teeSignerOfToken: async () => ({}),
    l1Client: () => ({
      readContract: async ({ args: [id] }: { args: [Hex] }) => {
        await l1.answersOne()
        return l1.spent.has(id)
      },
      multicall: async ({ contracts }: { contracts: { args: [Hex] }[] }) => {
        await l1.answers()
        return contracts.map(({ args: [id] }) => ({ status: "success", result: l1.spent.has(id) }))
      },
    }),
  })
  errors = []
  unsubscribe = onReported((payload) => errors.push(payload))
  container = document.createElement("div")
  document.body.append(container)
  root = pageRoot(container)
  await act(async () =>
    root.render(
      <MemoryRouter>
        <ActivityDetailHost>
          <Row />
        </ActivityDetailHost>
      </MemoryRouter>,
    ),
  )
})
afterEach(async () => {
  unsubscribe()
  await act(async () => root.unmount())
  container.remove()
  closeTestSession()
  vi.unstubAllGlobals()
})

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))
const open = async (burn: WithdrawalRecord = record) => {
  await act(async () => host.withdrawalExit(burn, { kind: "finalize" }))
  await settle()
}
const press = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name,
  )!
  await act(async () => button.click())
  await settle()
}
/** The message of the open exit, by the amount it shows. */
const offered = () =>
  [FIRST, SECOND, other].filter(({ amount }) =>
    document.body.textContent!.includes(
      `${recoveryCopy.amount}${amount} ${displayTokenSymbol(record.tokenSymbol)}`,
    ),
  )

it("offers another message once one could not be released, then comes back to it", async () => {
  for (const [i, message] of [FIRST, SECOND, FIRST].entries()) {
    await open()
    expect(offered()).toEqual([message])
    await press(copy.button)
    await vi.waitFor(() => expect(errors).toHaveLength(i + 1))
    // A failed release leaves its exit open on the same message.
    expect(offered()).toEqual([message])
    await press(sheetCopy.close)
    expect(offered()).toEqual([])
  }
})

it("says so when L1 released every message, or does not answer, and opens no exit", async () => {
  l1.spent = new Set([FIRST.withdrawalId, SECOND.withdrawalId])
  await open()
  l1.answers = () => Promise.reject(new Error("no answer"))
  await open()
  expect(offered()).toEqual([])
  expect(errors.map(({ title, message }) => [title, message])).toEqual(
    (["withdraw.alreadyReleased", "withdraw.releaseUnread"] as const).map((code) => [
      copy.failed,
      errorMessage(new WalletError(code)),
    ]),
  )
})

it("closes once a relayer released its message first, and offers the one that is left", async () => {
  const wake = vi.spyOn(session, "wake")
  await open()
  l1.spent.add(FIRST.withdrawalId)
  await press(copy.button)
  expect(offered()).toEqual([])
  expect(wake).toHaveBeenCalledWith(session.withdrawalTracker)
  await open()
  expect(offered()).toEqual([SECOND])
  expect(errors).toEqual([])
})

it("leaves what the user opened since alone, while it opens and once it ends", async () => {
  let answer = () => {}
  const later = () => new Promise<void>((resolve) => (answer = resolve))
  l1.answers = later
  await open()
  await open(other)
  await act(async () => answer())
  expect(offered()).toEqual([other])
  await press(sheetCopy.close)

  l1.answers = async () => {}
  await open()
  l1.answersOne = later
  l1.spent.add(FIRST.withdrawalId)
  await press(copy.button)
  await open(other)
  await act(async () => answer())
  await settle()
  expect(offered()).toEqual([other])
})

it("opens no exit once the user opened and closed another while L1 answered", async () => {
  let answer = () => {}
  l1.answers = () => new Promise<void>((resolve) => (answer = resolve))
  await open()
  await open(other)
  await press(sheetCopy.close)
  await act(async () => answer())
  await settle()
  expect(offered()).toEqual([])
})
