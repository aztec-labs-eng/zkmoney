import type { Address } from "viem"
import {
  derivePeerCashAccount,
  memoryStore,
  peerCashFailure,
  type Failure,
  type PeerCash,
  type PeerCashOuts,
  type PeerCashSale,
  type Service,
} from "@obsidion/front-core"
import type { SipaKeys } from "../../deposit/sipaRail"

export interface PeerCashFlowState {
  view: "list" | "form" | "withdraw" | "status"
  busy: boolean
  /** The last command's failure, shown until the next one starts. */
  failure?: Failure
  /** The cash-out the withdraw and status views show. */
  index?: number
  /** Its account, which the withdrawal pays. */
  address?: Address
}

export type PeerCashFlowEvent =
  | { type: "show"; view: "list" | "form" }
  | { type: "status"; index: number }
  | { type: "busy" }
  | { type: "checked"; index: number; address: Address }
  | { type: "cancelled" }
  | { type: "failed"; failure: Failure }

export function peerCashFlowTransition(
  s: PeerCashFlowState,
  e: PeerCashFlowEvent,
): PeerCashFlowState {
  if (e.type === "busy") return { ...s, busy: true, failure: undefined }
  if (e.type === "failed") return { ...s, busy: false, failure: e.failure }
  if (e.type === "checked")
    return { view: "withdraw", busy: false, index: e.index, address: e.address }
  if (e.type === "cancelled") return { ...s, busy: false }
  if (e.type === "status") return { view: "status", busy: false, index: e.index }
  return { view: e.view, busy: false }
}

export interface PeerCashFlowDeps {
  cashOuts: PeerCashOuts
  keys: Service<SipaKeys> | null
  peerCash: () => Promise<PeerCash>
  /** Opens on the list when the account has cash-outs. */
  hasCashOuts: boolean
  /** The cash-out whose status it opens on. */
  open?: number
}

/** Starts a cash-out: Peer checks the payee before any funds move, then the withdrawal pays its account. */
export function openPeerCashFlow({
  cashOuts,
  keys,
  peerCash,
  hasCashOuts,
  open,
}: PeerCashFlowDeps) {
  const state = memoryStore<PeerCashFlowState>(
    open !== undefined
      ? { view: "status", busy: false, index: open }
      : { view: hasCashOuts ? "list" : "form", busy: false },
  )
  const dispatch = (e: PeerCashFlowEvent) => state.set(peerCashFlowTransition(state.get(), e))
  let ended: AbortSignal | undefined
  const account = async (index: number) => {
    if (!keys) throw new Error("no account keys")
    return derivePeerCashAccount((await keys.ready(ended)).msk, index)
  }
  const run = async (work: () => Promise<void>) => {
    dispatch({ type: "busy" })
    try {
      await work()
    } catch (e) {
      if (!ended?.aborted) dispatch({ type: "failed", failure: peerCashFailure(e) })
    }
  }
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      ended = signal
    },
    show: (view: "list" | "form") => dispatch({ type: "show", view }),
    status: (index: number) => dispatch({ type: "status", index }),
    sell: (sale: PeerCashSale, amount: bigint) =>
      run(async () => {
        await (await peerCash()).checkSale(sale, amount)
        // Durable before the withdrawal: the task finds the account's funds by its index.
        const record = await cashOuts.create(
          { ...sale, amount: String(amount) },
          async (index) => (await account(index)).address,
        )
        const address = record.address as Address
        if (!ended?.aborted) dispatch({ type: "checked", index: record.index, address })
      }),
    /** The withdrawal closed before it went out. */
    abandon: async () => {
      const { index } = state.get()
      if (index !== undefined) await cashOuts.remove(index)
      dispatch({ type: "show", view: "form" })
    },
    /** Returns an order's unsold USDC to the cash-out's account on Base. */
    cancel: (index: number, depositId: string) =>
      run(async () => {
        await (await peerCash()).withdraw(await account(index), depositId)
        if (!ended?.aborted) dispatch({ type: "cancelled" })
      }),
  }
}
