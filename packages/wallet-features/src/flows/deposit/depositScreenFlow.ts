import type { Address } from "viem"
import type { SipaIntentName } from "@obsidion/core/oxide"
import {
  isTagPresentationPending,
  memoryStore,
  unresolvedSendState,
  userFlowActive,
  type DepositDisplayFacts,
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
  type WalletPlatform,
  amountBucket,
  clockPasses,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import { openDepositHandOutFlow, type HandOutSource } from "./depositHandOutFlow"
import type { SipaAddresses } from "./sipaAddresses"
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
import { selectDemoAddress, selectDepositHold, selectPoolRead } from "./depositScreenView"
import { settledInCoin, type DepositTarget, type ShownAddress } from "../../sipa/depositTarget"
import type { WalletKind } from "../../deposit/depositStart"

export const COPIED_MS = 2_000

export interface DepositScreenInputs {
  bridgeMode: boolean
  resume: (kind: WalletKind | "pick", saved?: SavedL1Wallet) => void
  watching: boolean
  decimals: { coin: number; settlement: number }
  leave: () => void
}

export interface DepositScreenDeps {
  l1Wallet: Pick<L1Wallet, "view">
  platform: Pick<WalletPlatform, "telemetry" | "errors" | "now">
  clock: Pick<Page, "now" | "seconds">
  initial: DepositScreenState
  records: ReadonlyStore<{ records: readonly SipaDeposit[] }>
  passedAt?: ReadonlyStore<number | undefined>
  owed: ReadonlyStore<boolean>
  quotes: (token: Address, intent: SipaIntentName) => QueryEntry<DepositDisplayFacts>
  target: ReadonlyStore<DepositTarget | undefined>
  identity: ReadonlyStore<IdentityView>
  registrations: RegistrationReads
  sipaAddresses: Pick<SipaAddresses, "depositAddress"> | null
  demoDepositAddress?: (tag: string) => ShownAddress
  prover: ReadonlyStore<ProvingState>
  holds: ReadonlyStore<RecordSet<UnresolvedSend>>
}

export interface DepositScreenFlow {
  state: ReadonlyStore<DepositScreenState>
  target: ReadonlyStore<DepositTarget | undefined>
  start(signal: AbortSignal): void
  handOut: Omit<ReturnType<typeof openDepositHandOutFlow>, "start">
  watched(): string | undefined
  quote(): QueryEntry<DepositDisplayFacts>
  pickToken(token: DepositTokenOption): void
  entry(entry?: DepositEntry): void
  sender(saved?: SavedL1Wallet): void
  pick(step: DepositScreenState["picking"]): void
  open(sheet: DepositSheet): void
  shut(kind: DepositSheet["kind"]): void
  close(): void
  copied(): void
  showAddress(): void
  coin(symbol: string): void
  dropAddress(): void
  readFailed(): void
  carry(amount: CarriedAmount): void
  awaitConnect(wait: ConnectWait): void
  awaitAccount(wait: AccountWait): void
  dropAccount(): void
  held(send?: UnresolvedSend): void
  holdError(on: boolean): void
  arrivalClosed(address: string): void
}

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
    demoDepositAddress,
    prover,
    holds,
  }: DepositScreenDeps,
  latest: () => DepositScreenInputs,
): DepositScreenFlow {
  const state = memoryStore<DepositScreenState>(initial)
  const claiming = () => isTagPresentationPending(registrations, identity.get().value)
  const source = (): HandOutSource => {
    const { value } = identity.get()
    return {
      handle: value?.handle,
      account: value?.address,
      addresses: (!claiming() && sipaAddresses) || undefined,
    }
  }
  const handOut = openDepositHandOutFlow(
    () => ({ sheetOpen: state.get().sheet?.kind === "address" }),
    source,
    records,
    platform,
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

  const quote = () => quotes(state.get().token.settlesIn, owed.get() ? "registration" : "deposit")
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

  const sheet = () => {
    const s = state.get()
    if (s.sheet?.kind !== "address") return
    const address = shown()
    const { running, capped } = handOut.state.get()
    const holding = s.start?.address === "creating" || s.start?.address === "capped"
    if (!address) return void (!running && !capped && !holding && shut("address"))
    if (target.get() || reported.has(address.address)) return
    reported.add(address.address)
    platform.telemetry.event("deposit_address_shown", {
      address_source: address.source,
      asset: "main",
    })
  }

  const watched = () => {
    const { sheet, funded } = state.get()
    if (!latest().watching || funded !== undefined) return undefined
    if (sheet?.kind === "fund" || sheet?.kind === "sent") return undefined
    return shown()?.address
  }

  const observed = () => {
    const key = watched()?.toLowerCase()
    if (!key || passedAt.get() === undefined) return undefined
    const record = records.get().records.find((r) => r.sipaAddress.toLowerCase() === key)
    return record?.observedFrom ? record : undefined
  }

  const watch = () => {
    const record = observed()
    if (!record || state.get().funded !== undefined) return
    const { decimals } = latest()
    const registration = target.get()
    const coin = 10n ** BigInt(decimals.coin)
    const unit = 10n ** BigInt(decimals.settlement)
    const amount = settledInCoin(BigInt(record.heldBalance ?? 0), decimals)
    const floor =
      registration?.floor === undefined ? undefined : (registration.floor * coin + unit - 1n) / unit
    if (amount === 0n || (registration && (floor === undefined || amount < floor))) return
    dispatch({ type: "funded", amount })
    platform.telemetry.event("deposit_funded", {
      funding: "external",
      asset: "main",
      amount_bucket: amountBucket(amount, decimals.coin),
      ...(registration && { registration: true }),
    })
  }

  let looked: string | undefined
  const look = (pass: boolean) => {
    const address = watched()
    const moved = address !== looked
    looked = address
    if ((pass || moved) && observed()) dispatch({ type: "read" })
    watch()
  }

  const follow = () => {
    if (owed.get()) {
      if (!owing) platform.telemetry.onboardingEvent("registration_deposit_opened")
      owing = true
    } else if (owing) {
      owing = false
      latest().leave()
    }
  }

  let poolAsked: (Pick<HandOutSource, "handle" | "addresses"> & { opens: boolean }) | undefined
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

  return {
    state: state.readonly,
    target,
    handOut,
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
      const offs = [
        state.subscribe(followQuote),
        owed.subscribe(followQuote),
        l1Wallet.view.subscribe(settle),
        state.subscribe(sheet),
        handOut.state.subscribe(sheet),
        state.subscribe(() => look(false)),
        handOut.state.subscribe(() => look(false)),
        records.subscribe(watch),
        passedAt.subscribe(() => look(true)),
        owed.subscribe(follow),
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
    entry: (entry) => dispatch({ type: "entry", entry }),
    sender: (saved) => dispatch({ type: "sender", saved }),
    pick: (step) => dispatch({ type: "picking", step }),
    open(sheet) {
      if (sheet.kind === "fund" && (shown()?.withheld || shown()?.paused)) return
      dispatch({ type: "open", sheet })
    },
    shut,
    close() {
      dropHandOff()
      dispatch({ type: "close" })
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
        if (!shown()) void handOut.handOut()
      }
      dispatch({ type: "coin", symbol })
    },
    dropAddress() {
      handOut.drop()
      dropHandOff()
      dispatch({ type: "dropped" })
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
