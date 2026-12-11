/**
 * A split's link as a payer with an account opens it: it waits while their sends are unknown, and a
 * signup it hosts leaves before the page sends the new account Home.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { bytesToHex } from "viem"
import {
  memoryStore,
  type RecordSet,
  type Session,
  type Split,
  type Transaction,
} from "@obsidion/front-core"
import copy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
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
) {
  const session: Session = openTestSession()
  const rows = (over?: RecordSet<Transaction>) =>
    memoryStore<RecordSet<Transaction>>(over ?? { records: [], loaded: true, failed: false })
      .readonly
  Object.defineProperty(session, "page", {
    configurable: true,
    value: {
      ...session.page,
      splitOf: testQuery()<[string], Split | null>("split", { load: async () => SPLIT }),
    },
  })
  Object.defineProperty(session, "reads", {
    configurable: true,
    value: { ...session.reads, paying: rows(sources.paying), transfers: rows(sources.transfers) },
  })
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/split"]}>
        <Trail />
        <Routes>
          <Route path="/" element={<p data-testid="home" />} />
          <Route
            path="/split"
            element={<SplitLandingScreen seed={SEED} account node={{} as AztecNode} />}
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
