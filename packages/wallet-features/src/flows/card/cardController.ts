/**
 * The card tab's flow: what the screens show, and the actions they run. The state is a memory
 * Store the view reads with `useStore`. Every action runs the client call, reloads the Vault's
 * state from the Card System and the chain, and reports a failure as a notice.
 */
import {
  bestEffort,
  CardApiError,
  CardSimError,
  CardStateError,
  CardTestModeError,
  createCardSim,
  memoryStore,
  WithdrawalRefused,
  type CardClient,
  type CardHistory,
  type CardSim,
  type CardLimits,
  type CardStatus,
  type IdentityProofProvider,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import copy from "../../card/card.copy"
import { fillCopy, formatCents, formatDuration, parseDollars } from "../../card/cardFormat"
import { cardProgramOf } from "../../card/cardRoute"
import { CardUnavailable, openCard, type CardProgramConfig, type CardSession } from "./cardWiring"

export type CardAction =
  | "load"
  | "setUp"
  | "apply"
  | "attach"
  | "lockToggle"
  | "replace"
  | "fund"
  | "withdraw"
  | "slowWithdraw"
  | "limits"
  | "history"
  | "dispute"
  | "recover"
  | "secrets"

export type CardView =
  | { phase: "loading" }
  | { phase: "unavailable"; reason: keyof typeof copy.unavailable }
  | { phase: "setup"; busy?: CardAction; notice?: string }
  | {
      phase: "ready"
      status: CardStatus
      limits: CardLimits | undefined
      history: CardHistory | undefined
      /** The program's change delay, for the copy that names it. */
      changeDelay: bigint
      exitDelay: bigint
      busy?: CardAction
      notice?: string
    }

export interface CardController {
  readonly view: ReadonlyStore<CardView>
  load(): Promise<void>
  setUp(): Promise<void>
  apply(identity: IdentityProofProvider): Promise<void>
  attach(): Promise<void>
  toggleLock(): Promise<void>
  replace(): Promise<void>
  fund(dollars: string): Promise<void>
  withdrawFast(dollars: string): Promise<void>
  requestExit(dollars: string): Promise<void>
  cancelExit(): Promise<void>
  payExit(): Promise<void>
  requestCaps(perTxnDollars: string, perDayDollars: string): Promise<void>
  loadHistory(): Promise<void>
  dispute(txnId: string): Promise<void>
  /** Moves the Vault of `previousAccount` to `newOwner` with the recovery key. */
  recover(previousAccount: string, newOwner: string): Promise<void>
  requestOwner(newOwner: string): Promise<void>
  /** The provider-encrypted card data for the card's secure display. */
  secrets(sessionId: string): Promise<unknown>
  /** The test environment's purchase tools. Undefined where the program runs on chain. */
  readonly sandbox: CardSim | undefined
  close(): void
}

export interface CardControllerDeps {
  session: CardSession
  /** For a test: the client in place of the one built over the session. */
  open?: (
    session: CardSession,
    signal?: AbortSignal,
    sim?: CardSim,
  ) => Promise<{ client: CardClient; program: CardProgramConfig }>
}

/** The text a failed action shows. */
export function failureText(err: unknown): string {
  if (err instanceof WithdrawalRefused) {
    return fillCopy(copy.withdraw.refused[err.reason], {
      amount: formatCents(err.withdrawableCents ?? 0n),
    })
  }
  if (err instanceof CardStateError) {
    return {
      no_vault: copy.error.stateNoVault,
      amount_zero: copy.error.amountZero,
      exit_not_open: copy.error.exitNotOpen,
      exit_delay: copy.error.exitDelay,
    }[err.reason]
  }
  if (err instanceof CardTestModeError) {
    return err.reason === "no_sim_token" ? copy.error.noSimToken : copy.error.testUnsupported
  }
  if (err instanceof CardSimError) return copy.error.simFailed
  if (err instanceof CardApiError) {
    if (err.error === "applications_paused") return copy.error.applications_paused
    if (err.error === "not_permitted") return copy.error.not_permitted
    if (err.error.startsWith("identity proof")) return copy.error.invalidIdentity
  }
  return copy.error.generic
}

export function createCardController(deps: CardControllerDeps): CardController {
  const { session } = deps
  const open = deps.open ?? openCard
  const state = memoryStore<CardView>({ phase: "loading" })
  let abort = new AbortController()
  let opened: Awaited<ReturnType<typeof open>> | undefined
  const ref = cardProgramOf(session)
  const sandbox =
    ref?.l2 === "test" && ref.simUrl ? createCardSim({ simUrl: ref.simUrl }) : undefined

  const ready = () => {
    const v = state.get()
    return v.phase === "ready" ? v : undefined
  }
  const notice = (text: string | undefined) => {
    const v = state.get()
    if (v.phase === "ready" || v.phase === "setup") state.set({ ...v, notice: text })
  }
  const busy = (action: CardAction | undefined) => {
    const v = state.get()
    if (v.phase === "ready" || v.phase === "setup") state.set({ ...v, busy: action })
  }

  async function client(): Promise<{ client: CardClient; program: CardProgramConfig }> {
    opened ??= await open(session, abort.signal, sandbox)
    return opened
  }

  /** Reads the Card System's status and the chain's limits into the view. */
  async function refresh(
    keep?: Partial<Pick<CardView & { phase: "ready" }, "history" | "notice">>,
  ) {
    const { client: c, program } = await client()
    if (!c.vault) {
      state.set({ phase: "setup" })
      return
    }
    const status = await c.status()
    const limits = await bestEffort("unknown", c.limits())
    const prev = ready()
    state.set({
      phase: "ready",
      status,
      limits,
      history: keep?.history ?? prev?.history,
      changeDelay: BigInt(program.userChangeDelay),
      exitDelay: BigInt(program.exitDelay),
      ...(keep?.notice !== undefined ? { notice: keep.notice } : {}),
    })
  }

  /** One action: marks it busy, reloads the view after it, and turns a failure into a notice. */
  async function act(action: CardAction, work: (c: CardClient) => Promise<string | void>) {
    if (abort.signal.aborted) return
    busy(action)
    try {
      const { client: c } = await client()
      const done = await work(c)
      await refresh({ notice: done ?? undefined })
    } catch (err) {
      if (err instanceof CardUnavailable) {
        state.set({ phase: "unavailable", reason: err.reason })
        return
      }
      notice(failureText(err))
      busy(undefined)
    }
  }

  const cents = (dollars: string): bigint => {
    const parsed = parseDollars(dollars)
    if (parsed === undefined) throw new CardStateError("amount_zero")
    return parsed
  }

  return {
    view: state.readonly,

    async load() {
      // A screen that closed and opened again (React runs an effect twice in development) reloads.
      if (abort.signal.aborted) abort = new AbortController()
      state.set({ phase: "loading" })
      try {
        const { client: c } = await client()
        // A Vault the wallet made earlier, on this or another device: found by its derived address.
        if (!c.vault) await c.find()
        await refresh()
      } catch (err) {
        if (err instanceof CardUnavailable) {
          state.set({ phase: "unavailable", reason: err.reason })
        } else {
          console.warn("[card] load failed", err)
          state.set({ phase: "unavailable", reason: "error" })
        }
      }
    },

    async setUp() {
      busy("setUp")
      try {
        const { client: c } = await client()
        await c.setUp()
        await refresh()
      } catch (err) {
        notice(failureText(err))
        busy(undefined)
      }
    },

    apply: (identity) =>
      act("apply", async (c) => {
        await c.apply(identity, new Date(session.page.now()).toISOString())
      }),

    attach: () =>
      act("attach", async (c) => {
        const card = (await c.status()).card
        if (!card) throw new CardStateError("no_vault")
        await c.attachCard(card.cardId)
      }),

    toggleLock: () =>
      act("lockToggle", async (c) => {
        const card = ready()?.status.card
        if (card?.userLocked) await c.unlock()
        else await c.lock()
      }),

    replace: () => act("replace", async (c) => void (await c.replace())),

    fund: (dollars) =>
      act("fund", async (c) => {
        await c.fund(cents(dollars))
        return copy.fund.done
      }),

    withdrawFast: (dollars) =>
      act("withdraw", async (c) => {
        await c.withdrawFast(cents(dollars))
        return copy.withdraw.fast.done
      }),

    requestExit: (dollars) =>
      act("slowWithdraw", async (c) => {
        await c.requestExit(cents(dollars))
        return copy.withdraw.slow.done
      }),

    cancelExit: () =>
      act("slowWithdraw", async (c) => {
        await c.cancelExit()
        return copy.withdraw.slow.done
      }),

    payExit: () =>
      act("slowWithdraw", async (c) => {
        await c.exit()
        return copy.withdraw.slow.done
      }),

    requestCaps: (perTxn, perDay) =>
      act("limits", async (c) => {
        const a = cents(perTxn)
        const b = cents(perDay)
        await c.requestCaps(a, b)
        const delay = formatDuration(opened ? BigInt(opened.program.userChangeDelay) : 0n)
        return `${copy.limits.done} ${fillCopy(copy.limits.body, { delay })}`
      }),

    async loadHistory() {
      busy("history")
      try {
        const { client: c } = await client()
        const history = await c.history()
        await refresh({ history })
      } catch (err) {
        notice(failureText(err))
        busy(undefined)
      }
    },

    dispute: (txnId) =>
      act("dispute", async (c) => {
        await c.dispute(txnId)
        return copy.history.disputed
      }),

    recover: (previousAccount, newOwner) =>
      act("recover", async (c) => {
        const found = await c.recoverVault(previousAccount, newOwner)
        return found ? copy.recovery.done : copy.recovery.notFound
      }),

    requestOwner: (newOwner) =>
      act("recover", async (c) => {
        await c.requestController(newOwner)
        return copy.recovery.done
      }),

    async secrets(sessionId) {
      const { client: c } = await client()
      return c.secrets(sessionId)
    },

    sandbox,

    close: () => abort.abort(),
  }
}
