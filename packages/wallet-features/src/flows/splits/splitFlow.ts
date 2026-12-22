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
  ownTag?: string
  saved: readonly number[]
  opened(created: CreatedSplit): void
}

export interface SplitFlow {
  state: ReadonlyStore<SplitScreenState>
  setTotal(value: string): void
  setNote(value: string): void
  more(): void
  fewer(): void
  add(typed: string): Promise<boolean>
  remove(place: number): void
  rename(place: number, name: string): void
  typing(): void
  custom(): void
  even(): void
  setAmount(place: number, value: string): void
  setMyName(name: string): void
  setMine(value: string): void
  fill(place: number | "mine"): void
  next(): void
  back(): void
  setWay(id: number, on: boolean): void
  create(): Promise<void>
  start(signal: AbortSignal): void
}

const text = (atomic: bigint | undefined, decimals: number) =>
  atomic === undefined ? "" : fixedCents({ atomic, decimals })

function sharesRange(count: number): string {
  return count >= 5 ? "5+" : String(count)
}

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
    registered: (tag: string) => Promise<boolean>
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
