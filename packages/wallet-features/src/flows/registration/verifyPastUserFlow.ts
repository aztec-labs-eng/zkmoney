/** The past-user modal: the old wallet's address, its lookup, the connect intent and the free claim. */
import type { Hex } from "viem"
import {
  derived,
  lookup,
  memoryStore,
  RECEIVE_TO_ACCOUNT,
  valueOf,
  waitingPastUserLink,
  type Navigate,
  type Page,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { chooseOwnName, type ChosenNameClaim } from "./chooseOwnName"
import { ADDRESS_RE, type LookupState, type PastUser } from "../../registration/pastUser"

/** Text that can still become an address as the user types. */
const ADDRESS_PREFIX_RE = /^0(x[0-9a-fA-F]{0,40})?$/

export interface VerifyDeps {
  /** The modal's session: its past-user check, and what its free claim's `chooseOwnName` reads. */
  session: Session &
    Parameters<typeof chooseOwnName>[0] & { page: Pick<Page, "query">; pastUser: PastUser }
  /** The page's connected L1 account: the wallet's, not the app's pick. */
  l1Account: ReadonlyStore<Hex | undefined>
  claim: ChosenNameClaim
  /** Whether an address is on the past-user list. */
  lookup: (address: Hex) => Promise<boolean>
  /** The account has its tag already, so a pass earns only the paylink. */
  registered?: boolean
}

/** The modal's latest render. */
export interface VerifyInputs {
  /** Opens the wallet's connect picker. */
  connect(): Promise<void>
  navigate: Navigate
  /** Opens the free name's pick. */
  choose(): void
  /** The paid tag waiting on activation, which a pass claims at the free price. */
  tag?: string
}

export function openVerifyPastUserFlow(deps: VerifyDeps, latest: () => VerifyInputs) {
  const { session, l1Account, lookup: isPastUser } = deps
  const { pastUser } = session
  const account = () => (session.account ? valueOf(session.account) : undefined)
  const owner = () => account()?.getAddress().toString()
  const address = memoryStore<string>(pastUser.current(owner()).account ?? "")
  /** Off between a start's abort and the next start: no lookup runs for a closed modal. */
  const active = memoryStore(false)
  const pastUsers = session.page.query<[Hex], boolean>("pastUserLookup", {
    load: (old) => isPastUser(old),
    stale: 0,
  })
  const answer = lookup(
    derived([address, active], (a, on) => (on && ADDRESS_RE.test(a) ? (a as Hex) : undefined)),
    pastUsers,
    { delayMs: 350 },
  )
  const progress = memoryStore<{ claiming: boolean; error?: unknown }>({ claiming: false })
  const view = derived([address, answer, progress], (a, found, p) => {
    const state: LookupState = !ADDRESS_RE.test(a)
      ? { kind: a && !ADDRESS_PREFIX_RE.test(a) ? "invalid" : "idle" }
      : found.status === "answered"
      ? { kind: found.value ? "found" : "not-found" }
      : { kind: found.status === "failed" ? "error" : "loading" }
    return { address: a, lookup: state, ...p }
  })
  /** What to do once a wallet connects: fill the address, or go on to sign. */
  let pending: "fill" | "sign" | null = null

  const same = (other: string) => other.toLowerCase() === address.get().toLowerCase()
  const { tabStash } = session.page.platform.storage
  /** The past-user link waiting in this tab, which a pass shows as its ticket. */
  const link = memoryStore<string | undefined>(undefined)
  const linkRead = lookup(link, session.linkStatus, { delayMs: 0 })
  const ticket = derived([link, linkRead], (fragment, read) => {
    if (fragment === undefined) return undefined
    const note = read.status === "answered" && read.key === fragment ? read.value.link : undefined
    return { amount: note?.baseUnits, senderTag: note?.senderTag }
  })
  /**
   * Where a pass goes from the modal. Before any account it goes to its link's signup, which the
   * link pays. With no link left it goes to the free name's pick. A signed-in pass with a link, or
   * with a tag to claim, stays on its ticket.
   */
  const handOff = () => {
    link.set(waitingPastUserLink(tabStash))
    const fragment = link.get()
    const { navigate, choose, tag } = latest()
    if (deps.registered || pastUser.current(owner()).step !== "confirmed") return
    if (fragment ? owner() !== undefined : tag !== undefined) return
    pastUser.setOpen(false)
    if (fragment) navigate(`/link#${fragment}`, { replace: true, state: RECEIVE_TO_ACCOUNT })
    else choose()
  }
  const check = (old: Hex) =>
    void pastUser.check(old, account(), session.linkStatus, deps.registered).then(handOff)
  const connecting = (next: "fill" | "sign") => {
    pending = next
    void latest().connect()
  }

  return {
    view,
    ticket,
    type: (text: string) => address.set(text),
    retry: () => answer.retry(),
    connectWallet() {
      const connected = l1Account.get()
      if (connected) address.set(connected)
      else connecting("fill")
    },
    sign() {
      const connected = l1Account.get()
      if (connected && same(connected)) check(connected)
      else connecting("sign")
    },
    /** A verified past user's free claim of the paid tag waiting on activation. */
    async claimTag(tag: string) {
      const obsidionAccount = account()
      const wallet = valueOf(session.wallet)
      if (!obsidionAccount || !wallet || progress.get().claiming) return
      progress.set({ claiming: true })
      try {
        const over = deps.claim(session, wallet, true, "past_user")
        await chooseOwnName(session, tag, obsidionAccount, over)
        session.page.platform.telemetry.onboardingEvent("name_route_chosen", { route: "past_user" })
        pastUser.setOpen(false)
      } catch (error) {
        progress.set({ claiming: false, error })
      }
    },
    start(signal: AbortSignal) {
      active.set(true)
      const off = answer.subscribe(() => {})
      let last: Hex | undefined
      // A different wallet connected: its address replaces the typed one and is checked first.
      const unwatch = l1Account.subscribe(() => {
        const connected = l1Account.get()
        const before = last
        last = connected
        const next = pending
        if (!connected || connected === before || !next) return
        pending = null
        if (next === "sign" && same(connected)) check(connected)
        else address.set(connected)
      })
      last = l1Account.get()
      // A pass kept from before this modal opened.
      handOff()
      signal.addEventListener("abort", () => (unwatch(), off(), active.set(false)))
    },
  }
}
