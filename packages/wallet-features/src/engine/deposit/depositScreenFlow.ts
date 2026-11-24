/** The deposit screen's flow: its sheets, the wallet steps it holds, and the router's start. */
import {
  memoryStore,
  type ReadonlyStore,
  type SipaDeposit,
  type UnresolvedSend,
  type Session,
} from "@obsidion/front-core"
import { fireEvent, fireOnboardingEvent } from "../../../lib/analytics"
import type { ScreenFlow } from "../../../ui/useScreenFlow"
import { openDepositHandOutFlow, type HandOutInputs } from "../depositHandOutFlow"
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
} from "@obsidion/wallet-features/engine/deposit/depositScreenTransition"
import type { DepositTarget, ShownAddress } from "@obsidion/wallet-features/sipa/depositTarget"
import type { SavedL1Wallet } from "@obsidion/front-core"
import type { WalletKind } from "@obsidion/wallet-features/deposit/depositStart"
import type { L1Wallet } from "@obsidion/front-core"
import { amountBucket } from "@obsidion/wallet-features/amountBucket"

/** How long the sheet says "Address copied!" before it waits for the funds, to the next second. */
export const COPIED_MS = 2_000

export interface DepositScreenInputs extends Omit<HandOutInputs, "sheetOpen"> {
  /** The location that carried `startDeposit` in its router state: it opens the deposit modal. */
  startKey?: string
  /** Clears the router state that opened the deposit modal. */
  clearStart: () => void
  /** The desktop launcher sends with no connected wallet. */
  bridgeMode: boolean
  /** The latest render's connect picker, or the connect it started. */
  pickerShown: () => boolean
  /** Carries a held step on with the wallet as it is now. */
  resume: (kind: WalletKind | "pick", saved?: SavedL1Wallet) => void
  /** The registration's address, shown in place of a handed-out one. */
  target?: DepositTarget
  /** A demo page's fixture address, shown in place of a handed-out one. */
  demo?: ShownAddress
  /** The shown address's funds are read: a coin is picked, and the page is no demo. */
  watching: boolean
  /** The picked coin's decimals, and those of the row token the rail reads balances in. */
  decimals: { coin: number; settlement: number }
  /** Leaves the screen: the registration's funds landed, and Home carries its progress. */
  leave: () => void
}

export interface DepositScreenDeps {
  l1Wallet: Pick<L1Wallet, "view">
  clock: Pick<Session["page"], "now" | "seconds">
  initial: DepositScreenState
  /** The rail's records, and when its last pass read L1. */
  records: ReadonlyStore<{ records: readonly SipaDeposit[] }>
  passedAt: ReadonlyStore<number | undefined>
  /** Whether the wallet owes its registration deposit. */
  owed: ReadonlyStore<boolean>
  friendlyError: (e: unknown) => string
}

export interface DepositScreenFlow extends ScreenFlow {
  state: ReadonlyStore<DepositScreenState>
  /** The screen's address. */
  handOut: Omit<ReturnType<typeof openDepositHandOutFlow>, "start">
  /** The shown address, watched for a send from elsewhere while no sheet tracks its funds. */
  watched(): string | undefined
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
  { l1Wallet, clock, initial, records, passedAt, owed, friendlyError }: DepositScreenDeps,
  latest: () => DepositScreenInputs,
): DepositScreenFlow {
  const state = memoryStore<DepositScreenState>(initial)
  const handOut = openDepositHandOutFlow(
    () => ({ ...latest(), sheetOpen: state.get().sheet?.kind === "address" }),
    records,
    friendlyError,
  )
  const dispatch = (event: DepositScreenEvent) =>
    state.set(depositScreenTransition(state.get(), event))
  let screen: AbortSignal | undefined
  let handOff: (() => void) | undefined
  const dropHandOff = () => {
    handOff?.()
    handOff = undefined
    dispatch({ type: "copied", on: false })
  }
  const shown = () => latest().target?.address ?? handOut.state.get().address ?? latest().demo
  const reported = new Set<string>()
  let owing = false

  const settle = () => {
    const view = l1Wallet.view.get()
    const { bridgeMode, pickerShown, resume } = latest()
    const { waits } = state.get()
    const outcome = walletWaitOutcome(waits, {
      canFund: bridgeMode || !!view.account,
      account: view.account,
      accounts: view.accounts,
      pickerOpen: view.reopening || pickerShown(),
    })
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
    const { running, capped } = handOut.state.get()
    const holding = s.start?.address === "creating" || s.start?.address === "capped"
    if (!address) return void (!running && !capped && !holding && shut("address"))
    if (latest().target || reported.has(address.address)) return
    reported.add(address.address)
    fireEvent("deposit_address_shown", { address_source: address.source })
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
    const { decimals, target } = latest()
    const coin = 10n ** BigInt(decimals.coin)
    const unit = 10n ** BigInt(decimals.settlement)
    const amount = (BigInt(record.heldBalance ?? 0) * coin) / unit
    // Rounded up, so a coin with fewer decimals still covers all of the floor.
    const floor = target?.floor === undefined ? undefined : (target.floor * coin + unit - 1n) / unit
    if (amount === 0n || (target && (floor === undefined || amount < floor))) return
    dispatch({ type: "funded", amount })
    fireEvent("deposit_funded", {
      funding: "external",
      amount_bucket: amountBucket(amount, decimals.coin),
      ...(target && { registration: true }),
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
      if (!owing) fireOnboardingEvent("registration_deposit_opened")
      owing = true
    } else if (owing) {
      owing = false
      latest().leave()
    }
  }

  const shut = (kind: DepositSheet["kind"]) => {
    if (kind === "address") dropHandOff()
    dispatch({ type: "shut", kind })
  }

  return {
    state: state.readonly,
    handOut,
    watched,
    start(signal) {
      screen = signal
      handOut.start(signal)
      settle()
      sheet()
      look(false)
      follow()
      const offs = [
        l1Wallet.view.subscribe(settle),
        state.subscribe(sheet),
        handOut.state.subscribe(sheet),
        state.subscribe(() => look(false)),
        handOut.state.subscribe(() => look(false)),
        records.subscribe(watch),
        passedAt.subscribe(() => look(true)),
        owed.subscribe(follow),
      ]
      signal.addEventListener("abort", () => {
        for (const off of offs) off()
        dropHandOff()
      })
    },
    entry: (entry) => dispatch({ type: "entry", entry, startKey: latest().startKey }),
    sender: (saved) => dispatch({ type: "sender", saved }),
    pick: (step) => dispatch({ type: "picking", step }),
    open: (sheet) => dispatch({ type: "open", sheet }),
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
      const due = clock.now() + COPIED_MS
      handOff = clock.seconds.subscribe(() => {
        if (clock.seconds.get() < due) return
        handOff?.()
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
