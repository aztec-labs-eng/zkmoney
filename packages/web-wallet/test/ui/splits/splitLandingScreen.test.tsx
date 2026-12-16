/**
 * A split's link as a payer opens it. A visitor picks their name from the bill, or takes the open
 * place by its link, or lands on its ways to pay where the list names nobody. With an account it
 * waits while their sends are unknown, and a signup it hosts leaves before the page sends the new
 * account Home. The requester's own link opens the split's own page.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { bytesToHex, hexToBytes } from "viem"
import {
  createPaidClaims,
  memoryBackend,
  memoryStore,
  openDatabase,
  splitShareRequestId,
  type PaidClaims,
  type Store,
  type RecordSet,
  type Session,
  type Split,
  type SplitRecord,
  type Transaction,
} from "@obsidion/front-core"
import requestCopy from "@obsidion/wallet-features/requests/RequestLandingScreen/RequestLandingScreen.copy"
import notReadyCopy from "@obsidion/wallet-features/requests/LinkNotReady/LinkNotReady.copy"
import copy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import { fmt } from "../../../src/lib/fmt"
import { seedOnboarded, setIdentity } from "../../support/identity"
import { closeTestSession, pageRoot, seedDeviceKeys } from "../../support/page"
import { testQuery } from "../../support/query"

vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

const { openTestSession } = await import("../../support/session")
const { SplitLandingScreen } = await import(
  "../../../src/ui/splits/SplitLandingScreen/SplitLandingScreen"
)

const DOLLAR = 10n ** 6n
const SEED = bytesToHex(new Uint8Array(32).fill(7))
const SPLIT: Split = {
  createdAt: 1_800_000_000_000,
  note: "Dinner",
  token: { address: `0x${"1b".repeat(32)}`, decimals: 6, symbol: "USDC" },
  requester: { tag: "honk" },
  mineAtomic: 5n * DOLLAR,
  shares: [
    { payer: { tag: "sam" }, amountAtomic: 5n * DOLLAR, state: "owed" },
    { payer: { name: "Bo" }, amountAtomic: 5n * DOLLAR, state: "owed" },
  ],
  cancelled: false,
}
const UNREAD: RecordSet<Transaction> = { records: [], loaded: false, failed: true }

let host: HTMLDivElement
let root: Root
let entries: { pathname: string; state: unknown }[]

beforeEach(async () => {
  await setIdentity(null)
  await seedDeviceKeys({ passkeyMap: null })
  entries = []
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  closeTestSession()
})

/** Every location the router shows, in order. */
function Trail() {
  const { pathname, state } = useLocation()
  entries.push({ pathname, state })
  return null
}

/** The signup the page hosts: its exit replaces the entry with its own state, as `go` does. */
function Signup() {
  const navigate = useNavigate()
  const { pathname, hash, state } = useLocation()
  const { next } = state as { next: string }
  return (
    <button
      type="button"
      data-testid="signup-exit"
      onClick={() => navigate({ pathname, hash }, { replace: true, state: { next } })}
    />
  )
}

/** Opens the split's link in a session whose two sources of sends read as given. */
async function open(
  sources: { paying?: RecordSet<Transaction>; transfers?: RecordSet<Transaction> } = {},
  {
    split = SPLIT,
    account = true,
    held,
    published = true,
    arrives = null,
    claims,
    clock,
  }: {
    split?: Split
    account?: boolean
    held?: RecordSet<SplitRecord>
    published?: boolean
    arrives?: Split | null
    claims?: PaidClaims
    /** The page's clock, in place of the wall clock. */
    clock?: Store<number>
  } = {},
) {
  const session: Session = openTestSession()
  const rows = (over?: RecordSet<Transaction>) =>
    memoryStore<RecordSet<Transaction>>(over ?? { records: [], loaded: true, failed: false })
      .readonly
  Object.defineProperty(session, "page", {
    configurable: true,
    value: {
      ...session.page,
      splitOf: testQuery()<[string], Split | null>("split", {
        load: async () => (published ? split : null),
      }),
      splitArrivalOf: testQuery()<[string], Split | null>("splitArrival", {
        load: async () => arrives,
      }),
      ...(claims && { paidClaims: claims }),
      ...(clock && { seconds: clock.readonly, now: () => clock.get() }),
    },
  })
  Object.defineProperty(session, "reads", {
    configurable: true,
    value: { ...session.reads, paying: rows(sources.paying), transfers: rows(sources.transfers) },
  })
  if (held)
    Object.defineProperty(session, "splits", {
      configurable: true,
      value: {
        view: memoryStore<RecordSet<SplitRecord>>(held).readonly,
      },
    })
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/split"]}>
        <Trail />
        <Routes>
          <Route path="/" element={<p data-testid="home" />} />
          <Route path="/splits/:index" element={<p data-testid="own-split" />} />
          <Route path="/requests" element={<p data-testid="requests" />} />
          <Route
            path="/split"
            element={<SplitLandingScreen seed={SEED} account={account} node={{} as AztecNode} />}
          >
            <Route index element={<Signup />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    ),
  )
  await act(async () => {})
}

const find = (id: string) => document.querySelector(`[data-testid="${id}"]`)
const button = (title: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button, [role=button]")).find(
    (b) => b.textContent === title,
  )
const homes = () => entries.filter((e, i) => e.pathname === "/" && entries[i - 1]?.pathname !== "/")

it.each([
  { failed: "neither", sources: {}, home: true, held: undefined },
  { failed: "the request rows", sources: { paying: UNREAD }, home: false, held: true },
  { failed: "this device's sends", sources: { transfers: UNREAD }, home: false, held: true },
])(
  "holds a signed-in payer on the list while a source of sends has failed: $failed",
  async ({ sources, home, held }) => {
    await seedOnboarded({ handle: "sam" }, "localhost")
    await open(sources)
    expect(!!find("home")).toBe(home)
    expect(button(copy.continue)?.disabled).toBe(held)
  },
)

it("opens the requester's own link on the split's own page", async () => {
  await seedOnboarded({ handle: "honk" }, "localhost")
  await open(
    {},
    { held: { records: [{ ...SPLIT, index: 3, version: 1 }], loaded: true, failed: false } },
  )
  expect(find("own-split")).not.toBeNull()
  expect(entries.at(-1)?.pathname).toBe("/splits/3")
})

it.each([
  { case: "holds no matching split", held: { records: [], loaded: true, failed: false } },
  { case: "failed to load its splits", held: { records: [], loaded: false, failed: true } },
])("opens the requester's own link on Requests when this device $case", async ({ held }) => {
  await seedOnboarded({ handle: "honk" }, "localhost")
  await open({}, { held })
  expect(find("requests")).not.toBeNull()
  expect(button(copy.signIn)).toBeUndefined()
})

it("waits on a link opened before its split is on chain, and shows it once it lands", async () => {
  await open({}, { published: false, account: false })
  expect(find("link-not-ready")?.textContent).toContain(notReadyCopy.justCreated.split)
  await act(async () => root.unmount())
  root = pageRoot(host)
  await open({}, { published: false, arrives: SPLIT, account: false })
  expect(find("link-not-ready")).toBeNull()
  expect(find("split-landing")).not.toBeNull()
})

it("says a link still not on chain a minute on may need its sender, and keeps looking", async () => {
  const clock = memoryStore(1_000)
  await open({}, { published: false, account: false, clock })
  expect(find("link-not-ready")?.textContent).toContain(notReadyCopy.justCreated.split)
  await act(async () => clock.set(1_000 + 60_000))
  expect(find("link-not-ready")?.textContent).toContain(notReadyCopy.askSender)
  expect(find("link-not-ready")?.textContent).toContain(notReadyCopy.stillChecking)
})

it("sends a new account Home once, after the signup it hosts leaves", async () => {
  await open()
  const press = (b: Element | null | undefined) => act(async () => (b as HTMLButtonElement).click())
  await press(document.querySelector('[role="radio"]'))
  await press(button(copy.continue))
  await press(
    Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.includes(copy.zkMoney),
    ),
  )
  await press(button(copy.createAccount))
  await act(async () => seedOnboarded({ handle: "sam" }, "localhost"))
  expect(find("signup-exit")).not.toBeNull()
  expect(homes()).toHaveLength(0)
  await act(async () => (find("signup-exit") as HTMLButtonElement).click())
  expect(find("home")).not.toBeNull()
  expect(homes()).toHaveLength(1)
})

const owed = (payer: Split["shares"][number]["payer"]) =>
  ({ payer, amountAtomic: 5n * DOLLAR, state: "owed" } as const)
const landing = () => find("split-landing") as HTMLElement
const back = () => document.querySelector(`[aria-label="${copy.back}"]`)

it("shows a visitor the bill, who still owes, who paid, and the open place as a link", async () => {
  const split: Split = {
    ...SPLIT,
    shares: [
      owed({ name: "Bo" }),
      { ...owed({ name: "Ada" }), state: "paid" },
      { ...owed({ open: true }), state: "paid" },
      owed({ open: true }),
    ],
  }
  await open({}, { split, account: false })
  const text = landing().textContent ?? ""
  expect(text).toContain("Dinner")
  expect(text).toContain(fmt(copy.caption, { total: "$25.00", count: 5 }))
  expect(text).toContain(copy.paidRow)
  expect(text).toContain(fmt(copy.requesterTag, { tag: "honk" }))
  expect(document.querySelectorAll('[role="radio"]')).toHaveLength(1)
  expect(button(copy.continue)?.disabled).toBe(true)
  await act(async () => button(copy.notOnList)!.click())
  expect(landing().dataset.step).toBe("route")
  expect(back()).not.toBeNull()
})

it("asks a visitor to ask the requester when no place is open", async () => {
  await open({}, { account: false })
  expect(button(copy.notOnList)).toBeUndefined()
  expect(landing().textContent).toContain(fmt(copy.askToAdd, { tag: "honk" }))
})

it("opens a visitor on the ways to pay where the list names nobody, with no way back", async () => {
  const split: Split = { ...SPLIT, shares: [owed({ open: true }), owed({ open: true })] }
  await open({}, { split, account: false })
  expect(landing().dataset.step).toBe("route")
  const text = landing().textContent ?? ""
  expect(text).toContain("$5.00")
  expect(text).toContain(fmt(copy.yourShareOf, { note: "Dinner" }))
  expect(text).toContain(copy.howToPay)
  expect(text).not.toContain("honk")
  expect(back()).toBeNull()
})

it("opens a visitor's claimed share on its paid page, with Remind an hour on", async () => {
  const claims = createPaidClaims({ db: openDatabase(memoryBackend()) })
  const requestId = splitShareRequestId(hexToBytes(SEED), 1)
  await claims.save({ requestId, method: 0, at: Date.now() - 2 * 60 * 60_000 })
  await open({}, { account: false, claims })
  await act(async () => {})
  expect(landing().dataset.step).toBe("paid")
  expect(find("paid-claim")?.textContent).toContain(
    fmt(requestCopy.waitingConfirm, { tag: "honk" }),
  )
  expect(button(fmt(requestCopy.remind, { tag: "honk" }))).toBeDefined()
})
