/**
 * The split form's screen flow: the bill and who pays it, then how they can pay, then the split
 * created and its page opened.
 */
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  amountBucket,
  memoryStore,
  type PlatformTelemetry,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { fixedCents } from "../../money"
import {
  listFull,
  nameOf,
  payerOf,
  shownWays,
  splitFormView,
  splitScreenStart,
  splitScreenTransition,
  type SplitScreenEvent,
  type SplitScreenState,
} from "./splitForm"
import type { CreatedSplit, NewSplit } from "./splits"

/**
 * The account token's decimals, once its Service is ready. A build or read that fails waits for the
 * Service's next build instead of giving up, so a form opened while the wallet starts fills in.
 */
export async function tokenDecimals(
  session: Pick<Session, "token">,
  signal: AbortSignal,
): Promise<number> {
  const token = session.token
  if (!token) throw new WalletError("wallet.notReady", "no token yet")
  for (;;) {
    try {
      return (await (await token.ready(signal)).fetchTokenInformation()).decimals
    } catch (e) {
      if (signal.aborted) throw e
    }
    await new Promise<void>((resolve) => {
      const done = () => (off(), signal.removeEventListener("abort", done), resolve())
      const off = token.subscribe(done)
      signal.addEventListener("abort", done)
    })
  }
}

export interface SplitInputs {
  /** The account's own tag, which can't pay its split. */
  ownTag?: string
  /** The ids of the account's saved ways to pay. */
  saved: readonly number[]
  /** Opens the split's page once it is created. */
  opened(created: CreatedSplit): void
}

export interface SplitFlow {
  state: ReadonlyStore<SplitScreenState>
  setTotal(value: string): void
  setNote(value: string): void
  more(): void
  fewer(): void
  /**
   * Adds a typed name or @tag: a tag the registry holds as that tag, any other as a name. False
   * when it is refused, with the reason in the state. Nothing else is added while a tag is checked.
   */
  add(typed: string): Promise<boolean>
  remove(place: number): void
  /** Gives a named or open place a typed name; an empty one opens it to anyone. */
  rename(place: number, name: string): void
  /** The entry being typed changed, so the last refusal no longer applies. */
  typing(): void
  /** Custom amounts, each starting at its even share. */
  custom(): void
  /** Sets every custom amount back to its even share. */
  even(): void
  /** Leaves custom amounts for the even split, as the app's Split evenly does. */
  leaveCustom(): void
  setAmount(place: number, value: string): void
  /** The name the requester goes by on the split's list; an empty one lists their tag. */
  setMyName(name: string): void
  setMine(value: string): void
  /** Gives the place, or the requester's own part, what is left of the bill. */
  fill(place: number | "mine"): void
  /** On to how they can pay, once the amounts add up. */
  next(): void
  back(): void
  setWay(id: number, on: boolean): void
  create(): Promise<void>
  start(signal: AbortSignal): void
}

const text = (atomic: bigint | undefined, decimals: number) =>
  atomic === undefined ? "" : fixedCents({ atomic, decimals })

/** How many payers a split lists besides its requester, in the ranges `split_created` reports. */
function sharesRange(count: number): string {
  return count >= 5 ? "5+" : String(count)
}

/** `split_created`: how many payers the split lists, and the range its total falls in. */
function reportCreated(
  telemetry: Pick<PlatformTelemetry, "event">,
  split: NewSplit,
  decimals: number,
) {
  const total = split.shares.reduce((sum, share) => sum + share.amountAtomic, split.mineAtomic)
  telemetry.event("split_created", {
    shares: sharesRange(split.shares.length),
    amount_bucket: amountBucket(total, decimals),
  })
}

export function openSplitFlow(
  deps: {
    create: (split: NewSplit) => Promise<CreatedSplit>
    decimals: (signal: AbortSignal) => Promise<number>
    /**
     * Whether the registry holds a tag. One it can't read lets the tag on, since creating the split
     * checks every tag again.
     */
    registered: (tag: string) => Promise<boolean>
    /** A bill to start from, such as Receive's amount and note. */
    from?: { total?: string; note?: string }
    telemetry: Pick<PlatformTelemetry, "event">
  },
  latest: () => SplitInputs,
): SplitFlow {
  const state = memoryStore(splitScreenStart(deps.from?.total, deps.from?.note))
  const dispatch = (event: SplitScreenEvent) => state.set(splitScreenTransition(state.get(), event))
  const evenAmounts = () => {
    const s = state.get()
    const view = splitFormView({ ...s, custom: false })
    const decimals = s.decimals ?? 0
    dispatch({ type: "custom", each: text(view.each, decimals), mine: text(view.mine, decimals) })
  }
  return {
    state: state.readonly,
    setTotal: (value) => dispatch({ type: "total", value }),
    setNote: (value) => dispatch({ type: "note", value }),
    more: () => dispatch({ type: "more" }),
    fewer: () => dispatch({ type: "fewer" }),
    async add(typed) {
      if (state.get().checking || listFull(state.get())) return false
      const first = payerOf(typed, state.get(), latest().ownTag)
      let held = true
      if (typeof first !== "string" && "tag" in first) {
        dispatch({ type: "checking", tag: first.tag })
        held = (await bestEffort("contact.unavailable", deps.registered(first.tag))) !== false
      }
      const payer = held ? payerOf(typed, state.get(), latest().ownTag) : nameOf(typed, state.get())
      if (typeof payer === "string") {
        dispatch({ type: "refused", refusal: payer })
        return false
      }
      dispatch({ type: "add", payer })
      return true
    },
    remove: (place) => dispatch({ type: "remove", place }),
    rename: (place, name) => dispatch({ type: "rename", place, name }),
    typing: () => dispatch({ type: "typing" }),
    custom: evenAmounts,
    even: evenAmounts,
    leaveCustom: () => dispatch({ type: "even" }),
    setAmount: (place, value) => dispatch({ type: "amount", place, value }),
    setMine: (value) => dispatch({ type: "mine", value }),
    setMyName: (name) => dispatch({ type: "myName", name }),
    fill(place) {
      const s = state.get()
      const { left } = splitFormView(s)
      if (left === undefined || left <= 0n || s.decimals === undefined) return
      const value = text(left, s.decimals)
      dispatch(place === "mine" ? { type: "mine", value } : { type: "amount", place, value })
    },
    next() {
      if (splitFormView(state.get()).ready) dispatch({ type: "step", step: "ways" })
    },
    back: () => dispatch({ type: "step", step: "form" }),
    setWay: (id, on) => dispatch({ type: "way", id, on, saved: latest().saved }),
    async create() {
      const s = state.get()
      const view = splitFormView(s)
      if (s.creating || !view.ready || view.mine === undefined || s.decimals === undefined) return
      const split: NewSplit = {
        note: s.note,
        ...(s.myName && { myName: s.myName }),
        mineAtomic: view.mine,
        shares: s.places.map((place, i) => ({
          payer: place.payer,
          amountAtomic: view.amounts[i]!,
        })),
        ways: shownWays(s, latest().saved),
      }
      dispatch({ type: "creating" })
      try {
        const created = await deps.create(split)
        reportCreated(deps.telemetry, split, s.decimals)
        latest().opened(created)
      } catch (e) {
        dispatch({
          type: "failed",
          failure: e instanceof WalletError ? { code: e.code, data: e.data } : {},
        })
      }
    },
    start(signal) {
      void deps.decimals(signal).then(
        (decimals) => dispatch({ type: "token", decimals }),
        () => signal.aborted || dispatch({ type: "failed", failure: { code: "wallet.notReady" } }),
      )
    },
  }
}
