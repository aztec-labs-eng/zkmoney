import type { EngineClient } from "../engineClient/engineClient.ts"
import { afterPay, withGas, type PayRequest } from "../pay/pay.ts"
import { holdsNext, onWallet, paymentSince, queuePayment, type QueuedPayment } from "./payment.ts"

/** The payment the pay sheet confirmed. */
export type Send = {
  request: PayRequest
  /** When the person confirmed it. */
  confirmedAt: number
} & (
  | {
      /**
       * `waiting` for the last payment to end and the app in front, or `held` since the last one
       * failed while it waited.
       */
      step: "waiting" | "held"
      /** Cancelled or signed out: it never goes, and a closing sheet still shows its last step. */
      stopped?: true
    }
  | {
      step: "asked"
      /** Payments whose step began since then are the page's run of it. */
      at: number
      /** What the page's reply left: an outcome, a failure to show, or the form as it was. */
      result?: ReturnType<typeof afterPay>
      /**
       * Wallet carries a send, a withdrawal or a move to or from Savings: the pay sheet goes, and a
       * move's sheet says it's on its way.
       */
      carried?: true
    }
)

export interface Sends {
  get(): Send | undefined
  subscribe(listener: () => void): () => void
  /** The person confirmed `request`, in place of any earlier one. */
  pay(request: PayRequest): void
  /** The person lets a held payment go. */
  sendAnyway(): void
  /** Stops the payment while it waits, and says whether it stopped it. */
  cancel(): boolean
  /** A pay sheet opened, or a sheet went back to an earlier step: an earlier payment is gone. */
  clear(): void
}

/** The payments Wallet carries once their passkey answered: the rest wait for the page's reply. */
const CARRIED = new Set<PayRequest["method"]>(["send", "withdraw", "moveSavings"])

/** Whether the passkey can ask now: the app is in front, with the pay sheet's payment on screen. */
export interface AppFocus {
  inFront(): boolean
  subscribe(listener: () => void): () => void
}

/**
 * The pay sheet's payment, outside React (internal-docs/mobile/README.md). It waits until the last payment
 * ended and the passkey can ask, then asks the page and keeps what its reply left. Wallet carries a
 * send, a withdrawal or a move once a payment of its kind that began since the ask passed its
 * passkey, or once the page replied that it sent it. The payment outlives its sheet until the next
 * one opens: a sheet that the claim sheet showed in place of shows it again.
 */
export function followSends(
  engine: Pick<EngineClient, "payment" | "request" | "requestSigned" | "getState" | "subscribe">,
  app: AppFocus,
): Sends {
  const { payment } = engine
  let current: Send | undefined
  let queue: QueuedPayment | undefined
  /** The page keeps the waiting payment, so a restart that drops it can say so. */
  let kept = false
  const listeners = new Set<() => void>()
  const set = (next: Send | undefined) => {
    current = next
    for (const listener of listeners) listener()
  }
  /** Stops a waiting payment. A sign-out wipes the page's account, which needs no `forget`. */
  const stop = (forget: boolean) => {
    queue?.cancel()
    queue = undefined
    if (kept && forget) void engine.request("queueAction", { action: "forget" })
    kept = false
    if (current && current.step !== "asked" && !current.stopped) set({ ...current, stopped: true })
  }
  const ask = async ({ request, confirmedAt }: Send, mine: QueuedPayment) => {
    // The page takes the waiting payment out once it hears the request.
    kept = false
    // Payments from here on are this one's. The last one can end in the same millisecond.
    const at = Math.max(Date.now(), (payment.get()?.since ?? 0) + 1)
    set({ request, confirmedAt, step: "asked", at })
    // Only a payment may ask the passkey, and only one the person confirmed.
    const reply =
      request.method === "createRequestLink"
        ? await engine.request(request.method, request.params)
        : await engine.requestSigned(request.method, request.params)
    if (queue !== mine || current?.step !== "asked") return
    const result = afterPay(request, reply)
    const carried = result.outcome?.kind === "sent" && CARRIED.has(request.method)
    set({ ...current, result, ...(carried && { carried: true as const }) })
  }
  const follow = () => {
    if (current?.step === "asked") {
      const { request, at, carried } = current
      if (carried || !CARRIED.has(request.method)) return
      const ours = paymentSince(payment.get(), at)
      if (ours?.kind === request.method && onWallet(ours)) set({ ...current, carried: true })
      return
    }
    if (!queue || !current) return
    if (!engine.getState()?.account) return stop(false)
    if (queue.hear(payment.get(), app.inFront()) && current.step === "waiting")
      set({ ...current, step: "held" })
  }
  payment.subscribe(follow)
  app.subscribe(follow)
  engine.subscribe(follow)
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    pay(request) {
      stop(true)
      const waiting: Send = { request, confirmedAt: Date.now(), step: "waiting" }
      const mine = queuePayment(() => void ask(waiting, mine))
      queue = mine
      set(waiting)
      follow()
      const { method, params } = request
      const gas = "gas" in params ? params.gas : undefined
      if (current !== waiting || !holdsNext(payment.get())) return
      // The page's queue keeps no reviewed fees, so an Invest withdrawal waits on its sheet.
      if (method === "createRequestLink" || method === "investWithdraw") return
      kept = true
      void engine.request("queueAction", {
        action: "hold",
        kind: method,
        amount: withGas(params.amount, BigInt(gas ?? 0)),
        ...("tag" in params && { tag: params.tag }),
        ...("requestId" in params && params.requestId && { requestId: params.requestId }),
        ...("requesterPin" in params &&
          params.requesterPin && { requesterPin: params.requesterPin }),
        ...("address" in params && { address: params.address }),
        ...("chainId" in params && { chainId: params.chainId }),
        ...(gas && { gas }),
      })
    },
    sendAnyway() {
      if (current?.step !== "held" || current.stopped) return
      queue?.sendAnyway()
      set({ ...current, step: "waiting" })
      follow()
    },
    cancel() {
      // A close in the frame the payment went finds it gone.
      if (queue && !queue.cancel()) return false
      stop(true)
      return true
    },
    clear() {
      stop(true)
      if (current) set(undefined)
    },
  }
}
