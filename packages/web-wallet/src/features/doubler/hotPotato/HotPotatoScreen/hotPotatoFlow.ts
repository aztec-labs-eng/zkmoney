/**
 * The hot potato screen's commands: grab, settle, move winnings home, and cancel. Each runs as its own operation behind
 * the passkey where it moves the account's funds. A grab is readied (its one-time account registered, its stake
 * approved) as soon as the price is known, so the tap goes straight to the passkey and the proof.
 */
import { bestEffort, memoryStore, type ErrorCode, type ReadonlyStore } from "@obsidion/front-core"
import type { HotPotatoState } from "@obsidion/sdk"
import { fmt } from "../../../../lib/fmt"
import type { Session } from "../../../../session/session"
import { failureCodeOf, isFlowCancelled, runOperation } from "../../../operations/operations"
import { doublerAmount } from "../../doubler"
import { sendOptions } from "../../doublerReads"
import { grabbable, hotPotatoScene } from "../hotPotato"
import copy from "./HotPotatoScreen.copy"

export type HotPotatoBusy = "grab" | "settle" | "sweep" | "cancel"

export interface HotPotatoFlowState {
  busy?: HotPotatoBusy
  /** A grab's passkey approved it: it proves and sends. */
  proving?: boolean
  /** The price a refused grab found instead, when another grab landed first. */
  moved?: bigint
  error?: ErrorCode
  /** The caught error behind `error`, so passkey policy refusals keep their own copy. */
  failure?: unknown
}

export interface HotPotatoFlow {
  state: ReadonlyStore<HotPotatoFlowState>
  start(signal: AbortSignal): void
  grab(price: bigint): Promise<void>
  settle(): Promise<void>
  sweep(): Promise<void>
  cancel(): Promise<void>
}

export function openHotPotatoFlow(
  session: Pick<Session, "operations" | "page" | "hotPotato">,
  fragment: string,
  /** A signed-in account: only it plays. */
  account: boolean,
): HotPotatoFlow {
  const { hotPotato, page } = session
  const entry = hotPotato.state(fragment)
  const state = memoryStore<HotPotatoFlowState>({})
  const client = () => hotPotato.client(fragment)
  const read = (): HotPotatoState | undefined => {
    const s = entry.get()
    return s.status === "ready" ? s.value : undefined
  }

  /** The price a grab was readied at; a new price readies again. */
  let prepared: bigint | undefined
  const prepare = () => {
    const now = read()
    if (!account || !now || state.get().busy) return
    if (!grabbable(hotPotatoScene(now, page.now())) || now.game.price === prepared) return
    prepared = now.game.price
    const price = prepared
    void bestEffort(
      "unknown",
      client().then((c) => c.prepare(price)),
    )
  }

  /** Runs one command as its own operation, ending with the game read again. */
  const run = async (
    busy: HotPotatoBusy,
    work: () => Promise<unknown>,
    refused?: (code: ErrorCode) => Promise<HotPotatoFlowState | undefined>,
  ) => {
    if (state.get().busy) return
    state.set({ busy })
    try {
      await work()
      state.set({})
    } catch (e) {
      if (isFlowCancelled(e)) return state.set({})
      console.warn(`[hot-potato] ${busy} failed`, e)
      const code = failureCodeOf(e)
      state.set((await refused?.(code)) ?? { error: code, failure: e })
    } finally {
      entry.refresh()
    }
  }

  const sweep = () =>
    run("sweep", () =>
      runOperation(
        session,
        { operationId: crypto.randomUUID(), flow: "hot-potato-sweep", summary: copy.sweepSummary },
        async (op) => {
          const potato = await client()
          const options = sendOptions(op)
          let moved = 0n
          for (
            let batch = await potato.sweep(options);
            batch > 0n;
            batch = await potato.sweep(options)
          )
            moved += batch
          return moved
        },
      ),
    )

  return {
    state: state.readonly,
    start(signal) {
      const off = entry.subscribe(prepare)
      signal.addEventListener("abort", off)
      prepare()
    },
    grab: (price) =>
      run(
        "grab",
        () =>
          runOperation(
            session,
            {
              operationId: crypto.randomUUID(),
              flow: "hot-potato-grab",
              summary: fmt(copy.grabSummary, { amount: doublerAmount(price) }),
            },
            async (op) =>
              (await client()).grab(price, {
                ...sendOptions(op),
                onAuthorized: () => state.set({ busy: "grab", proving: true }),
              }),
            (r) => r.txHash,
          ),
        async (code) => {
          if (code !== "hotPotato.priceMoved") return undefined
          const now = await bestEffort("unknown", entry.read())
          return { moved: now?.game.price, error: code }
        },
      ),
    settle: () =>
      run("settle", async () => {
        const result = await runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "hot-potato-settle",
            summary: copy.settleSummary,
          },
          async (op) => (await client()).settle(sendOptions(op)),
        )
        // The settle paid this wallet's one-time account: bring the winnings home straight away.
        if (result.mine) queueMicrotask(() => void sweep())
      }),
    sweep,
    cancel: () =>
      run("cancel", () =>
        runOperation(
          session,
          {
            operationId: crypto.randomUUID(),
            flow: "hot-potato-cancel",
            summary: copy.cancelSummary,
          },
          async (op) => (await client()).cancel(sendOptions(op)),
          (txHash) => txHash,
        ),
      ),
  }
}
