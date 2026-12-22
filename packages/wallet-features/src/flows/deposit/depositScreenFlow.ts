/** The deposit screen's flow: its sheets, the wallet steps it holds, and the router's start. */
import type { Address } from "viem"
import type { PinnedOxideDeployment, SipaIntentName } from "@obsidion/core/oxide"
import type { HeldCredential } from "@obsidion/sdk"
import {
  batch,
  derived,
  isTagPresentationPending,
  memoryStore,
  unresolvedSendState,
  userFlowActive,
  type DepositDisplayFacts,
  type DepositQuoteRail,
  type DepositTokenOption,
  type IdentityView,
  type ProvingState,
  type QueryEntry,
  type ReadonlyStore,
  type RecordSet,
  type RegistrationReads,
  type SipaDeposit,
  type UnresolvedSend,
  type Page,
  type SavedL1Wallet,
  type L1Wallet,
  type OperationRecord,
  type QueryState,
  selectSipaDeposit,
  type VerifiedDepositsProfile,
  type VerifiedFillRun,
  type WalletPlatform,
  amountBucket,
  clockPasses,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import { openDepositHandOutFlow, type HandOutSource } from "./depositHandOutFlow"
import {
  recordRail,
  sameRail,
  selectDepositRail,
  verifiedCoin,
  type DepositRail,
  type DepositRailReads,
} from "./depositRail"
import type { MainRailAddresses, VerifiedRailAddresses } from "./sipaAddresses"
import type { VerifiedFillRequests } from "./verifiedAddresses"
import {
  depositScreenTransition,
  walletWaitOutcome,
  type AccountWait,
  type CarriedAmount,
  type ConnectWait,
  type DepositEntry,
  type DepositScreenEvent,
  type DepositScreenState,
  type DepositSheet,
} from "./depositScreenTransition"
import {
  selectAddressTakesDeposits,
  selectDemoAddress,
  selectDepositHold,
  selectPoolRead,
  selectQuoteRail,
} from "./depositScreenView"
import { settledInCoin, type DepositTarget, type ShownAddress } from "../../sipa/depositTarget"
import type { WalletKind } from "../../deposit/depositStart"

/** How long the sheet says "Address copied!" before it waits for the funds, to the next second. */
export const COPIED_MS = 2_000

export interface DepositScreenInputs {
  /** The location that carried `startDeposit` in its router state: it opens the deposit modal. */
  startKey?: string
  /** Clears the router state that opened the deposit modal. */
  clearStart: () => void
  /** The desktop launcher sends with no connected wallet. */
  bridgeMode: boolean
  /** Carries a held step on with the wallet as it is now. */
  resume: (kind: WalletKind | "pick", saved?: SavedL1Wallet) => void
  /** The shown address's funds are read: a coin is picked, and the page is no demo. */
  watching: boolean
  /** The picked coin's decimals, and those of the row token the rail reads balances in. */
  decimals: { coin: number; settlement: number }
  /** Leaves Home's sheet: the registration's funds landed, and Home carries its progress. */
  leave: () => void
}

/** The verified rail's hand-out and what its choice reads, for an account that may deposit there. */
export interface DepositScreenVerified {
  addresses: VerifiedRailAddresses
  deployment: ReadonlyStore<QueryState<PinnedOxideDeployment>>
  /** The features document's `verifiedDeposits`. */
  profile: VerifiedDepositsProfile | undefined
  credential: ReadonlyStore<QueryState<HeldCredential | null>>
  /** Where `credential` stands at a moment: the verified feature's `selectCredential`. */
  standing: DepositRailReads["standing"]
  /** The verified pool's fill: its requests and its newest run. */
  fill: VerifiedFillRequests & { run: ReadonlyStore<VerifiedFillRun | undefined> }
  operations: ReadonlyStore<RecordSet<OperationRecord>>
  /** The addresses this device sent funds to (`selectPaidAddresses`). */
  paid: ReadonlyStore<ReadonlySet<string>>
  /** The Page's coarse clock, ms: an address's readiness moves on with it. */
  wallClock: ReadonlyStore<number>
}

export interface DepositScreenDeps {
  l1Wallet: Pick<L1Wallet, "view">
  /** Where the screen reports, and the hand-out's clock. */
  platform: Pick<WalletPlatform, "telemetry" | "errors" | "now">
  clock: Pick<Page, "now" | "seconds">
  initial: DepositScreenState
  /** The rail's records, and when its last pass read L1. */
  records: ReadonlyStore<{ records: readonly SipaDeposit[] }>
  passedAt?: ReadonlyStore<number | undefined>
  /** Whether the wallet owes its registration deposit. */
  owed: ReadonlyStore<boolean>
  /** The quote of the row a token settles on, for an intent and a rail: the page's `depositQuote`. */
  quotes: (
    token: Address,
    intent: SipaIntentName,
    rail?: DepositQuoteRail,
  ) => QueryEntry<DepositDisplayFacts>
  /** The registration's address, shown in place of a handed-out one. */
  target: ReadonlyStore<DepositTarget | undefined>
  /** The account the screen hands out for, and its claims: none while its name is being claimed. */
  identity: ReadonlyStore<IdentityView>
  registrations: RegistrationReads
  /** The account's address source. */
  sipaAddresses: MainRailAddresses | null
  /** The verified rail; none for a visitor, or where the account's credential is not read. */
  verified?: DepositScreenVerified
  /** A demo page's fixture address for a name, shown in place of a handed-out one. */
  demoDepositAddress?: (tag: string) => ShownAddress
  /** The page's proofs: the pool is not read while a user flow runs. */
  prover: ReadonlyStore<ProvingState>
  /** The saved send that holds new funding. */
  holds: ReadonlyStore<RecordSet<UnresolvedSend>>
}

export interface DepositScreenFlow {
  state: ReadonlyStore<DepositScreenState>
  /** The registration's address, shown in place of a handed-out one. */
  target: ReadonlyStore<DepositTarget | undefined>
  start(signal: AbortSignal): void
  /** The screen's address. */
  handOut: Omit<ReturnType<typeof openDepositHandOutFlow>, "start">
  /** The rail the screen hands out on, and how far its verified address is. */
  rail: ReadonlyStore<DepositRail>
  /** The shown address, watched for a send from elsewhere while no sheet tracks its funds. */
  watched(): string | undefined
  /** The picked coin's quote: its row's, for a registration's deposit while one is owed. */
  quote(): QueryEntry<DepositDisplayFacts>
  /**
   * The coin to deposit: the sheet sends it, and its row's quote shows. A shown verified address
   * gives way to an address on the new coin's rail when it does not take that coin.
   */
  pickToken(token: DepositTokenOption): void
  /** The one coin a verified address takes, once the deployment is read (`verifiedCoin`). */
  verifiedCoin(): string | undefined
  entry(entry?: DepositEntry): void
  /** The open modal's sender changed: to `saved`, or to an account no saved wallet names. */
  sender(saved?: SavedL1Wallet): void
  pick(step: DepositScreenState["picking"]): void
  open(sheet: DepositSheet): void
  shut(kind: DepositSheet["kind"]): void
  /** Closes the deposit modal and every sheet over it. */
  close(): void
  /** The address was copied: after the copied note, the sheet waits for the funds, or goes on waiting. */
  copied(): void
  /** Back to the address: a copy's pending hand-off goes with it. */
  showAddress(): void
  /** The address sheet for `symbol`, handing out an address when none shows. */
  coin(symbol: string): void
  /** The held address was spent or may be: the next sheet derives a fresh one. */
  dropAddress(): void
  /** The shown address stopped taking deposits: the open sheet hands out the next one. */
  nextAddress(): void
  readFailed(): void
  carry(amount: CarriedAmount): void
  /** Holds `wait` until the wallet the picker asks for connects. */
  awaitConnect(wait: ConnectWait): void
  /** Holds `wait` until the wallet grants its saved account. */
  awaitAccount(wait: AccountWait): void
  dropAccount(): void
  held(send?: UnresolvedSend): void
  holdError(on: boolean): void
  arrivalClosed(address: string): void
}

/**
 * The screen's state and address over the page's L1 wallet and the rail's reads. While the screen
 * shows, each change of the wallet settles the steps held for it, an address sheet with nothing
 * coming closes, and the first funds the watched address holds are kept.
 */
export function openDepositScreenFlow(
  {
    l1Wallet,
    platform,
    clock,
    initial,
    records,
    passedAt = memoryStore<number | undefined>(undefined).readonly,
    owed,
    quotes,
    target,
    identity,
    registrations,
    sipaAddresses,
    verified,
    demoDepositAddress,
    prover,
    holds,
  }: DepositScreenDeps,
  latest: () => DepositScreenInputs,
): DepositScreenFlow {
  const state = memoryStore<DepositScreenState>(initial)
  const claiming = () => isTagPresentationPending(registrations, identity.get().value)
  /** The account, and its address sources once its name is settled. */
  const source = (): HandOutSource => {
    const { value } = identity.get()
    const settled = !claiming()
    return {
      handle: value?.handle,
      account: value?.address,
      addresses: (settled && sipaAddresses) || undefined,
      verified: (settled && verified?.addresses) || undefined,
      request: (settled && verified?.fill.request) || undefined,
    }
  }
  // Without the verified rail the choice reads nothing, so no clock moves it.
  const wallClock = verified?.wallClock ?? memoryStore(0).readonly
  const railReads: ReadonlyStore<DepositRailReads | undefined> = verified
    ? derived(
        [
          verified.deployment,
          verified.credential,
          verified.fill.since,
          verified.fill.run,
          verified.operations,
          verified.paid,
        ],
        (deployment, credential, since, run, operations, paid) => ({
          deployment,
          profile: verified.profile,
          credential,
          standing: verified.standing,
          since,
          run,
          operations,
          paid,
        }),
      )
    : memoryStore<DepositRailReads | undefined>(undefined).readonly
  /** The rail the next hand-out takes; a registration's deposit is always plain. */
  const rail = derived(
    [records, state, owed, identity, wallClock, railReads],
    (all, s, isOwed, id, now, reads): DepositRail =>
      isOwed
        ? { kind: "plain" }
        : selectDepositRail(all, id.value?.address, s.token.address, now, reads),
    sameRail,
  )
  const handOut = openDepositHandOutFlow(
    () => ({ sheetOpen: state.get().sheet?.kind === "address" }),
    source,
    records,
    platform,
    rail,
  )
  const dispatch = (event: DepositScreenEvent) =>
    state.set(depositScreenTransition(state.get(), event))
  let screen: AbortSignal | undefined
  let handOff: AbortController | undefined
  const dropHandOff = () => {
    handOff?.abort()
    handOff = undefined
    dispatch({ type: "copied", on: false })
  }
  const demo = () =>
    selectDemoAddress(demoDepositAddress, state.get(), identity.get().value?.handle, claiming())
  const shown = () => target.get()?.address ?? handOut.state.get().address ?? demo()
  const reported = new Set<string>()
  let owing = false

  const quote = () => {
    const { token } = state.get()
    const intent = owed.get() ? "registration" : "deposit"
    const on = selectQuoteRail(records.get(), shown()?.address, rail.get())
    // A verified address swaps nothing, so its quote is for the coin sent.
    return quotes(on === "verified" ? token.address : token.settlesIn, intent, on)
  }
  /** The quote the screen shows, followed while it shows so each failed read is reported once. */
  let quoted: { entry: QueryEntry<DepositDisplayFacts>; off: () => void } | undefined
  const followQuote = () => {
    const entry = quote()
    if (quoted?.entry === entry) return
    quoted?.off()
    let failure = entry.get().error
    const report = () => {
      const { error } = entry.get()
      if (error === undefined || error === failure) return
      failure = error
      actionFailed(platform.telemetry.event, "deposit:facts", error)
    }
    quoted = { entry, off: entry.subscribe(report) }
  }

  /** A connect was out at the wallet's last change: the account it lands came from the picker. */
  let wasConnecting = false
  const settle = () => {
    const view = l1Wallet.view.get()
    const { bridgeMode, resume } = latest()
    const { waits } = state.get()
    const outcome = walletWaitOutcome(waits, {
      canFund: bridgeMode || !!view.account,
      account: view.account,
      accounts: view.accounts,
      pickerOpen: view.pickerOpen || view.connecting || wasConnecting,
    })
    wasConnecting = view.connecting
    dispatch({
      type: "settled",
      connect: outcome.connect !== "wait",
      account: outcome.account !== "wait",
    })
    if (outcome.connect === "land") resume(waits.connect!.kind, waits.connect!.saved)
    if (outcome.account === "land") resume(waits.account!.kind, waits.account!.saved)
  }

  /** The address sheet closes with nothing to show and nothing coming, and reports each address it shows. */
  const sheet = () => {
    const s = state.get()
    if (s.sheet?.kind !== "address") return
    const address = shown()
    const { running, capped, waiting } = handOut.state.get()
    const holding = s.start?.address === "creating" || s.start?.address === "capped"
    const coming = running || capped || holding || waiting !== undefined
    if (!address) return void (!coming && shut("address"))
    if (target.get() || reported.has(address.address)) return
    reported.add(address.address)
    platform.telemetry.event("deposit_address_shown", { address_source: address.source })
  }

  const watched = () => {
    const { sheet, funded } = state.get()
    if (!latest().watching || funded !== undefined) return undefined
    if (sheet?.kind === "fund" || sheet?.kind === "sent") return undefined
    return shown()?.address
  }

  /** The watched address's record, once a pass of this page has read it. */
  const observed = () => {
    const key = watched()?.toLowerCase()
    if (!key || passedAt.get() === undefined) return undefined
    const record = records.get().records.find((r) => r.sipaAddress.toLowerCase() === key)
    return record?.observedFrom ? record : undefined
  }

  /** The watched address's first funds; a target's address waits for its floor. */
  const watch = () => {
    const record = observed()
    if (!record || state.get().funded !== undefined) return
    const { decimals } = latest()
    const registration = target.get()
    const coin = 10n ** BigInt(decimals.coin)
    const unit = 10n ** BigInt(decimals.settlement)
    const amount = settledInCoin(BigInt(record.heldBalance ?? 0), decimals)
    // Rounded up, so a coin with fewer decimals still covers all of the floor.
    const floor =
      registration?.floor === undefined ? undefined : (registration.floor * coin + unit - 1n) / unit
    if (amount === 0n || (registration && (floor === undefined || amount < floor))) return
    dispatch({ type: "funded", amount })
    platform.telemetry.event("deposit_funded", {
      funding: "external",
      amount_bucket: amountBucket(amount, decimals.coin),
      ...(registration && { registration: true }),
    })
  }

  /** A pass, or a newly watched address, clears a failed check once it has a read; funds are kept. */
  let looked: string | undefined
  const look = (pass: boolean) => {
    const address = watched()
    const moved = address !== looked
    looked = address
    if ((pass || moved) && observed()) dispatch({ type: "read" })
    watch()
  }

  /** The registration's funds landed: Home carries its progress, not a plain deposit screen. */
  const follow = () => {
    if (owed.get()) {
      if (!owing) platform.telemetry.onboardingEvent("registration_deposit_opened")
      owing = true
    } else if (owing) {
      owing = false
      latest().leave()
    }
  }

  /** What this start last decided the pool read under: it asks again only when one changes. */
  let poolAsked: (Pick<HandOutSource, "handle" | "addresses"> & { opens: boolean }) | undefined
  /**
   * Reads the pool once the screen may, and again when the account or its address source changes
   * while it may: `handOut` joins a read in flight.
   */
  const readPool = () => {
    const { handle, addresses } = source()
    const saved = unresolvedSendState(holds.get())
    const { hold } = selectDepositHold(state.get(), saved, records.get().records)
    const busy = userFlowActive(prover.get())
    const opens = selectPoolRead(state.get(), handOut.state.get(), shown(), busy, hold)
    const asked = poolAsked
    if (asked?.opens === opens && asked.handle === handle && asked.addresses === addresses) return
    poolAsked = { opens, handle, addresses }
    if (opens) void handOut.handOut(0)
  }

  const shut = (kind: DepositSheet["kind"]) => {
    if (kind === "address") dropHandOff()
    dispatch({ type: "shut", kind })
  }

  /**
   * A held verified address gives way once the picked coin is not its route's, as its SIPA swaps
   * nothing and would never sweep another coin. Once the hand-out that held it settles, the new
   * coin's rail hands out in its place, from the pool alone unless the address sheet is open.
   */
  const dropStrayVerified = () => {
    const { address, running } = handOut.state.get()
    if (
      !address ||
      running ||
      recordRail(selectSipaDeposit(records.get(), address.address)) !== "verified"
    )
      return
    const coin = verifiedCoin(railReads.get())
    if (!coin || coin.toLowerCase() === state.get().token.address.toLowerCase()) return
    dropHandOff()
    batch(() => {
      handOut.drop()
      void handOut.handOut(state.get().sheet?.kind === "address" ? undefined : 0)
    })
  }

  /**
   * A held plain address gives way once the rail is the verified one, copied or not: the screen shows
   * the verified address when one is ready, else its wait. It stays only while money moves to it:
   * funds were seen, a send may still land, or a bridge-in is open. The fund sheet opens again on the
   * verified address.
   */
  const upgradePlain = () => {
    const { address, running } = handOut.state.get()
    if (!address || running || rail.get().kind !== "verified") return
    const all = records.get()
    if (recordRail(selectSipaDeposit(all, address.address)) === "verified") return
    const s = state.get()
    const { hold } = selectDepositHold(s, unresolvedSendState(holds.get()), all.records)
    if (s.funded !== undefined || hold.status !== "none" || s.sheet?.kind === "bridge") return
    const funding = s.sheet?.kind === "fund"
    dropHandOff()
    batch(() => {
      dispatch({ type: "awaiting", on: false })
      handOut.drop()
      const next = handOut.handOut(funding || s.sheet?.kind === "address" ? undefined : 0)
      if (!funding) return
      dispatch({ type: "open", sheet: { kind: "address" } })
      void next.then((ok) => {
        if (ok && state.get().sheet?.kind === "address")
          dispatch({ type: "open", sheet: { kind: "fund" } })
      })
    })
  }

  return {
    state: state.readonly,
    target,
    handOut,
    rail,
    watched,
    quote,
    start(signal) {
      screen = signal
      poolAsked = undefined
      handOut.start(signal)
      settle()
      sheet()
      look(false)
      follow()
      followQuote()
      readPool()
      upgradePlain()
      const offs = [
        state.subscribe(followQuote),
        owed.subscribe(followQuote),
        handOut.state.subscribe(followQuote),
        rail.subscribe(followQuote),
        l1Wallet.view.subscribe(settle),
        state.subscribe(sheet),
        handOut.state.subscribe(sheet),
        state.subscribe(() => look(false)),
        handOut.state.subscribe(() => look(false)),
        records.subscribe(watch),
        passedAt.subscribe(() => look(true)),
        owed.subscribe(follow),
        ...[state, handOut.state, railReads].map((store) => store.subscribe(dropStrayVerified)),
        ...[state, handOut.state, rail, holds].map((store) => store.subscribe(upgradePlain)),
        ...[state, handOut.state, target, records, holds, prover, identity, registrations.view].map(
          (store) => store.subscribe(readPool),
        ),
      ]
      signal.addEventListener("abort", () => {
        for (const off of offs) off()
        quoted?.off()
        quoted = undefined
        dropHandOff()
      })
    },
    pickToken: (token) => dispatch({ type: "token", token }),
    verifiedCoin: () => verifiedCoin(railReads.get()),
    entry: (entry) => dispatch({ type: "entry", entry, startKey: latest().startKey }),
    sender: (saved) => dispatch({ type: "sender", saved }),
    pick: (step) => dispatch({ type: "picking", step }),
    open(sheet) {
      const address = shown()
      // A withheld address is never funded: its broadcast lands first. Nor is a paused one.
      if (sheet.kind === "fund" && (address?.withheld || address?.paused)) return
      // Nor is a verified one past its deadline.
      const funds = sheet.kind === "fund" || sheet.kind === "bridge"
      if (
        funds &&
        address &&
        !selectAddressTakesDeposits(records.get(), address.address, clock.now())
      )
        return
      dispatch({ type: "open", sheet })
    },
    shut,
    close() {
      dropHandOff()
      const { startKey, clearStart } = latest()
      dispatch({ type: "close", startKey })
      if (startKey !== undefined) clearStart()
    },
    copied() {
      if (screen?.aborted) return
      dropHandOff()
      dispatch({ type: "copied", on: true })
      const beat = (handOff = new AbortController())
      void clockPasses(clock.seconds, clock.now() + COPIED_MS, beat.signal).then((passed) => {
        if (!passed || beat.signal.aborted) return
        handOff = undefined
        dispatch({ type: "awaiting", on: true })
      })
    },
    showAddress() {
      dropHandOff()
      dispatch({ type: "awaiting", on: false })
    },
    coin(symbol) {
      const { sheetCoin, funded } = state.get()
      if (funded === undefined) {
        if (sheetCoin !== undefined && sheetCoin !== symbol) dropHandOff()
        // Handed out before the sheet opens, so the sheet never shows with nothing coming.
        if (!shown()) void handOut.handOut()
      }
      dispatch({ type: "coin", symbol })
    },
    dropAddress() {
      handOut.drop()
      dropHandOff()
      dispatch({ type: "dropped" })
    },
    nextAddress() {
      const { address } = handOut.state.get()
      if (!address || selectAddressTakesDeposits(records.get(), address.address, clock.now()))
        return
      dropHandOff()
      dispatch({ type: "awaiting", on: false })
      // One change, so the open sheet sees the next hand-out coming and stays.
      batch(() => {
        handOut.drop()
        void handOut.handOut()
      })
    },
    readFailed: () => dispatch({ type: "readFailed" }),
    carry: (amount) => dispatch({ type: "carry", amount }),
    awaitConnect: (wait) => dispatch({ type: "awaitConnect", wait }),
    awaitAccount: (wait) => dispatch({ type: "awaitAccount", wait }),
    dropAccount: () => dispatch({ type: "dropAccount" }),
    held: (send) => dispatch({ type: "held", send }),
    holdError: (on) => dispatch({ type: "holdError", on }),
    arrivalClosed: (address) => dispatch({ type: "arrivalClosed", address }),
  }
}
