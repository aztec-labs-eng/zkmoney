import { grow } from "./earnMath"

/**
 * The Earn ledger: a browser-local simulation of a savings balance that compounds at the APY.
 * Nothing here touches the chain. `balance` is the amount in Earn at `accruedAt`; what it has
 * grown to since is derived on read and booked as a reward entry at the next event.
 */
export type EarnEntryKind = "transfer-in" | "transfer-out" | "reward"

export type EarnEntry = {
  id: string
  kind: EarnEntryKind
  /** Dollars, unrounded; the row formats it. */
  amount: number
  at: number
}

export type EarnState = {
  balance: number
  accruedAt: number
  /** Growth already folded into `balance` but under a cent, so not yet its own reward row. */
  pendingReward: number
  /** Sweep the cents of the Home balance into Earn. */
  includeCents: boolean
  /** Cents currently swept in, in dollars; returned when the sweep is turned off. */
  sweptCents: number
  /** Auto top-up on the 1st of every month; 0 when off. */
  monthlyTopUp: number
  /** `YYYY-MM` of the last month whose top-up ran. */
  monthlyAppliedKey: string
  entries: EarnEntry[]
}

export const EMPTY_EARN: EarnState = {
  balance: 0,
  accruedAt: 0,
  pendingReward: 0,
  includeCents: false,
  sweptCents: 0,
  monthlyTopUp: 0,
  monthlyAppliedKey: "",
  entries: [],
}

/** A day of unbooked growth is booked as its own reward row on the next read. */
const BOOK_AFTER_MS = 24 * 60 * 60 * 1000
/** Growth below this rides along until a row would show as more than $0.00. */
const MIN_REWARD_ROW = 0.005

const monthKey = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
}

let seq = 0
const entry = (kind: EarnEntryKind, amount: number, at: number): EarnEntry => ({
  id: `${at}-${seq++}`,
  kind,
  amount,
  at,
})

/** The balance as of `now`, growth since the last event included. */
export function liveBalance(state: EarnState, now: number): number {
  return grow(state.balance, now - state.accruedAt)
}

/** Rewards booked so far plus the growth not yet booked. */
export function totalRewards(state: EarnState, now: number): number {
  const booked = state.entries.reduce((sum, e) => (e.kind === "reward" ? sum + e.amount : sum), 0)
  return booked + state.pendingReward + (liveBalance(state, now) - state.balance)
}

/** Fold the growth since the last event into the balance, as a reward row once it shows as cents. */
export function settle(state: EarnState, now: number): EarnState {
  const live = liveBalance(state, now)
  const pending = state.pendingReward + (live - state.balance)
  const book = pending >= MIN_REWARD_ROW
  return {
    ...state,
    balance: live,
    accruedAt: now,
    pendingReward: book ? 0 : pending,
    entries: book ? [entry("reward", pending, now), ...state.entries] : state.entries,
  }
}

export function deposit(state: EarnState, amount: number, now: number): EarnState {
  if (!(amount > 0)) return state
  const settled = settle(state, now)
  return {
    ...settled,
    balance: settled.balance + amount,
    entries: [entry("transfer-in", amount, now), ...settled.entries],
  }
}

export function withdraw(state: EarnState, amount: number, now: number): EarnState {
  const settled = settle(state, now)
  const taken = Math.min(Math.max(amount, 0), settled.balance)
  if (!(taken > 0)) return state
  const remaining = settled.balance - taken
  return {
    ...settled,
    // Cents swept from Home leave with the balance rather than surviving as a phantom claim.
    sweptCents: Math.min(settled.sweptCents, remaining),
    balance: remaining,
    entries: [entry("transfer-out", taken, now), ...settled.entries],
  }
}

/** Turn the cents sweep on (moving `homeCents` in) or off (moving the swept cents back). */
export function setIncludeCents(
  state: EarnState,
  on: boolean,
  homeCents: number,
  now: number,
): EarnState {
  if (on === state.includeCents) return state
  if (on) {
    const next = deposit({ ...state, includeCents: true }, homeCents, now)
    return { ...next, sweptCents: homeCents }
  }
  const next = withdraw(state, state.sweptCents, now)
  return { ...next, includeCents: false, sweptCents: 0 }
}

export function setMonthlyTopUp(state: EarnState, amount: number, now: number): EarnState {
  return { ...state, monthlyTopUp: Math.max(amount, 0), monthlyAppliedKey: monthKey(now) }
}

/**
 * Housekeeping on every read: run a due monthly top-up (once per calendar month, when Home can
 * cover it) and book a reward row once a day of growth has gone unbooked. Returns the same object
 * when nothing changed.
 */
export function tick(state: EarnState, now: number, homeBalance: number): EarnState {
  let next = state
  const key = monthKey(now)
  if (next.monthlyTopUp > 0 && next.monthlyAppliedKey !== key && homeBalance >= next.monthlyTopUp) {
    next = { ...deposit(next, next.monthlyTopUp, now), monthlyAppliedKey: key }
  }
  if (next.balance > 0 && now - next.accruedAt >= BOOK_AFTER_MS) next = settle(next, now)
  return next
}

/** sessionStorage/localStorage-shaped seam. */
export type StringStore = Pick<Storage, "getItem" | "setItem">

export const EARN_STORAGE_KEY = "webwallet.earn"

/** One ledger per wallet address, all under a single key. */
export function loadEarn(store: StringStore, address: string): EarnState {
  try {
    const all = JSON.parse(store.getItem(EARN_STORAGE_KEY) ?? "{}") as Record<
      string,
      Partial<EarnState>
    >
    const saved = all[address]
    return saved ? { ...EMPTY_EARN, ...saved, entries: saved.entries ?? [] } : EMPTY_EARN
  } catch {
    return EMPTY_EARN
  }
}

export function saveEarn(store: StringStore, address: string, state: EarnState): void {
  let all: Record<string, EarnState> = {}
  try {
    all = JSON.parse(store.getItem(EARN_STORAGE_KEY) ?? "{}")
  } catch {
    all = {}
  }
  all[address] = state
  store.setItem(EARN_STORAGE_KEY, JSON.stringify(all))
}
