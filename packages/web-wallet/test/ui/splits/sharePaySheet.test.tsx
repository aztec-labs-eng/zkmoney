/**
 * The pay sheet a split's link opens over Home: it treats the payer's sends as unknown while one of
 * their sources has failed to read, and says when paying adds the requester to the contacts.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  memoryStore,
  type RecordSet,
  type Session,
  type Split,
  type Transaction,
} from "@obsidion/front-core"
import { linkShare } from "@obsidion/wallet-features/flows/splits/splitLanding"
import sheetCopy from "@obsidion/wallet-features/splits/SharePaySheet/SharePaySheet.copy"
import { balancesOf } from "../../support/balances"
import { testContacts } from "../../support/contacts"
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
const { SharePaySheet } = await import("../../../src/ui/splits/SharePaySheet/SharePaySheet")

const DOLLAR = 10n ** 18n
const SPLIT: Split = {
  createdAt: 1_800_000_000_000,
  note: "Dinner",
  token: { address: `0x${"1b".repeat(32)}`, decimals: 18, symbol: "DAI" },
  requester: { tag: "honk" },
  mineAtomic: 5n * DOLLAR,
  shares: [{ payer: { tag: "sam" }, amountAtomic: 5n * DOLLAR, state: "owed" }],
  cancelled: false,
}
const SHARE = linkShare(SPLIT, new Uint8Array(32).fill(7), 0)

const rows = (over: Partial<RecordSet<Transaction>> = {}) =>
  memoryStore<RecordSet<Transaction>>({ records: [], loaded: true, failed: false, ...over })
    .readonly

let host: HTMLDivElement
let root: Root
let contacts: ReturnType<typeof testContacts>

beforeEach(() => {
  contacts = testContacts()
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  closeTestSession()
})

/** Opens the sheet in a session whose two sources of sends read as given. */
async function open(
  sources: {
    paying?: RecordSet<Transaction>
    transfers?: RecordSet<Transaction>
  },
  {
    main = 100n * DOLLAR,
    onAddMoney,
  }: { main?: bigint; onAddMoney?: (atomic: bigint) => void } = {},
) {
  const session: Session = openTestSession({
    contacts,
    balances: balancesOf({ main, readThisSession: true, known: true }),
  })
  Object.defineProperty(session, "reads", {
    configurable: true,
    value: {
      ...session.reads,
      paying: rows(sources.paying),
      transfers: rows(sources.transfers),
    },
  })
  await act(async () =>
    root.render(
      <MemoryRouter>
        <SharePaySheet linkShare={SHARE} onClose={() => {}} {...(onAddMoney && { onAddMoney })} />
      </MemoryRouter>,
    ),
  )
  await act(async () => void (await contacts.all()))
}

/** Whether the sheet still checks the share, which keeps Pay off: the balance line is busy. */
const checking = () =>
  document.querySelector(".zkm-focus-sheet [aria-busy]")?.getAttribute("aria-busy")

it.each([
  { failed: "neither", sources: {}, known: true },
  {
    failed: "the request rows",
    sources: { paying: { records: [], loaded: false, failed: true } },
    known: false,
  },
  {
    failed: "this device's sends",
    sources: { transfers: { records: [], loaded: false, failed: true } },
    known: false,
  },
])(
  "keeps Pay off while a source of sends has failed to read: $failed",
  async ({ sources, known }) => {
    await open(sources)
    expect(checking()).toBe(String(!known))
  },
)

it.each([
  { saved: [], notice: true },
  { saved: [{ tag: "honk", name: "Honk", address: `0x${"11".repeat(32)}` }], notice: false },
])(
  "says the requester joins the contacts only when no saved contact holds their tag",
  async ({ saved, notice }) => {
    for (const entry of saved) await contacts.addEntry(entry)
    await open({})
    expect(!!document.querySelector(".ww-pay__notice")).toBe(notice)
  },
)

it("offers Add money for the share in place of Pay while the balance is short of it", async () => {
  const added: bigint[] = []
  await open({}, { main: DOLLAR, onAddMoney: (atomic) => added.push(atomic) })
  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".zkm-focus-sheet__actions button"),
  )
  const add = buttons.find((b) => b.textContent === sheetCopy.addMoney)
  expect(add?.disabled).toBe(false)
  expect(document.querySelector(".ww-pay__error")).toBeNull()
  await act(async () => add!.click())
  expect(added).toEqual([5n * DOLLAR])
})
