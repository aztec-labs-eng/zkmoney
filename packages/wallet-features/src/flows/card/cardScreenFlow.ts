/**
 * The state and commands of the Card tab. The state changes only through `cardTransition`. A command runs one card
 * flow through the kit, and it ends in an event that carries the result or the failure code.
 */
import {
  CardFlowError,
  CardServiceError,
  makeSessionKey,
  memoryStore,
  PartialWithdrawal,
  type CardOverview,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import type { CardKit } from "./cardKit"

export type CardAction =
  | "load"
  | "setup"
  | "fund"
  | "withdraw"
  | "requestExit"
  | "completeExit"
  | "lock"
  | "details"
  | "recover"
  | "registerAgain"

export interface CardCommandFailure {
  /** A `CardErrorCode`, a `CardFlowErrorCode`, or "unknown". */
  code: string
  /** The service's words, for the log: never shown without a code. */
  detail?: string
  /** What a stopped multi-step action had done. */
  doneCents?: string
}

export interface CardDetails {
  pan: string
  cvc: string
}

export interface CardState {
  /** The overview as last read; absent until the first read ends. */
  overview?: CardOverview
  /** The Vault index in use: the first Vault found, or 0 for a new one. */
  vaultIndex: number
  /** An action in flight. The screen disables its buttons. */
  busy?: CardAction
  failure?: CardCommandFailure
  details?: CardDetails
  /** The open independent withdrawal, if the user made one in this tab. */
  exit?: { cents: string; payableAt: number }
  /** The date a recovery applies. */
  recoveryAppliesAt?: number
}

export type CardEvent =
  | { type: "started"; action: CardAction }
  | { type: "overview"; overview: CardOverview; vaultIndex?: number }
  | { type: "failed"; failure: CardCommandFailure }
  | { type: "ended" }
  | { type: "details"; details: CardDetails | undefined }
  | { type: "exit"; exit: CardState["exit"] }
  | { type: "recovery"; appliesAt: number }

export const initialCardState: CardState = { vaultIndex: 0 }

export function cardTransition(s: CardState, e: CardEvent): CardState {
  switch (e.type) {
    case "started":
      return { ...s, busy: e.action, failure: undefined }
    case "overview":
      return { ...s, overview: e.overview, vaultIndex: e.vaultIndex ?? s.vaultIndex }
    case "failed":
      return { ...s, busy: undefined, failure: e.failure }
    case "ended":
      return { ...s, busy: undefined }
    case "details":
      return { ...s, details: e.details }
    case "exit":
      return { ...s, exit: e.exit }
    case "recovery":
      return { ...s, recoveryAppliesAt: e.appliesAt }
  }
}

/** The failure a thrown error stands for. */
export function failureOf(error: unknown): CardCommandFailure {
  if (error instanceof PartialWithdrawal)
    return {
      code: "partial_withdrawal",
      detail: String(error.cause),
      doneCents: error.withdrawnCents.toString(),
    }
  if (error instanceof CardFlowError) return { code: error.code, detail: error.message }
  if (error instanceof CardServiceError)
    return { code: error.code, detail: error.reason ?? error.message }
  return { code: "unknown", detail: error instanceof Error ? error.message : String(error) }
}

export interface CardScreenFlow {
  state: ReadonlyStore<CardState>
  start(signal: AbortSignal): void
  refresh(): Promise<void>
  /** `application` is the provider's application fields, which only a first set-up reads. */
  setUp(application: Record<string, unknown>): Promise<void>
  fund(cents: bigint): Promise<void>
  withdraw(cents: bigint): Promise<void>
  requestExit(cents: bigint): Promise<void>
  completeExit(cents: bigint): Promise<void>
  lock(locked: boolean): Promise<void>
  showDetails(): Promise<void>
  hideDetails(): void
  recover(): Promise<void>
  registerAgain(): Promise<void>
}

/**
 * `open` builds the kit when the screen first needs it: it waits for the session's wallet, token and TEE signer.
 */
export function openCardScreenFlow(deps: {
  open(signal?: AbortSignal): Promise<CardKit>
}): CardScreenFlow {
  const state = memoryStore<CardState>(initialCardState)
  const dispatch = (event: CardEvent) => state.set(cardTransition(state.get(), event))
  let ended = new AbortController()
  let kit: Promise<CardKit> | undefined
  const kitOf = () => (kit ??= deps.open(ended.signal))

  /** Runs `body` as the action, and turns a throw into the failure. */
  const act = async (action: CardAction, body: (kit: CardKit) => Promise<void>) => {
    if (state.get().busy) return
    dispatch({ type: "started", action })
    try {
      await body(await kitOf())
      dispatch({ type: "ended" })
    } catch (error) {
      dispatch({ type: "failed", failure: failureOf(error) })
    }
  }

  const read = async (kit: CardKit) =>
    dispatch({ type: "overview", overview: await kit.service.overview() })

  const flow: CardScreenFlow = {
    state: state.readonly,
    start(signal) {
      ended = new AbortController()
      signal.addEventListener("abort", () => ended.abort(), { once: true })
      kit = undefined
      void flow.refresh()
    },
    refresh: () =>
      act("load", async (kit) => {
        // A new device has no overview of Vaults: find them on chain, then read the overview.
        const { vaults } = await kit.flowsFor().findVaults()
        const first = vaults[0]
        const overview = await kit.service.overview()
        dispatch({ type: "overview", overview, vaultIndex: first?.index })
      }),
    setUp: (application) =>
      act("setup", async (kit) => {
        await kit.operate("Card: set up", (flows) =>
          flows.setUpCard(state.get().vaultIndex, application),
        )
        await read(kit)
      }),
    fund: (cents) =>
      act("fund", async (kit) => {
        await kit.operate(`Card: add $${cents}`, (flows) =>
          flows.fund(state.get().vaultIndex, cents),
        )
        await read(kit)
      }),
    withdraw: (cents) =>
      act("withdraw", async (kit) => {
        await kit.operate(`Card: withdraw $${cents}`, (flows) =>
          flows.withdraw(state.get().vaultIndex, cents),
        )
        await read(kit)
      }),
    requestExit: (cents) =>
      act("requestExit", async (kit) => {
        const { payableAt } = await kit.operate(
          "Card: request an independent withdrawal",
          (flows) => flows.requestExit(state.get().vaultIndex, cents),
        )
        dispatch({ type: "exit", exit: { cents: cents.toString(), payableAt } })
        await read(kit)
      }),
    completeExit: (cents) =>
      act("completeExit", async (kit) => {
        await kit.operate("Card: independent withdrawal", (flows) =>
          flows.completeExit(state.get().vaultIndex, cents),
        )
        dispatch({ type: "exit", exit: undefined })
        await read(kit)
      }),
    lock: (locked) =>
      act("lock", async (kit) => {
        const card = state.get().overview?.cards.find((c) => c.status !== "cancelled")
        if (!card) throw new CardFlowError("no_card", "There is no card to lock.")
        await (locked ? kit.service.lock(card.id) : kit.service.unlock(card.id))
        await read(kit)
      }),
    showDetails: () =>
      act("details", async (kit) => {
        const card = state
          .get()
          .overview?.cards.find((c) => c.status === "active" || c.status === "locked")
        if (!card) throw new CardFlowError("no_card", "There is no card to show.")
        // The session key stays in this closure: the Card API only forwards its encryption.
        const session = await makeSessionKey(kit.providerPublicKey)
        const secrets = await kit.service.secrets(card.id, session.sessionId)
        const plain = await session.decrypt(secrets)
        dispatch({ type: "details", details: plain })
      }),
    hideDetails: () => dispatch({ type: "details", details: undefined }),
    recover: () =>
      act("recover", async (kit) => {
        const { appliesAt } = await kit.operate("Card: recover the Vault", (flows) =>
          flows.recoverVault(state.get().vaultIndex),
        )
        dispatch({ type: "recovery", appliesAt })
      }),
    registerAgain: () =>
      act("registerAgain", async (kit) => {
        const { overview, vaultIndex } = state.get()
        const card = overview?.cards.find((c) => c.status !== "cancelled" && c.providerCardId)
        const caps = overview?.vault?.caps
        if (!card?.providerCardId || !caps)
          throw new CardFlowError("no_card", "The Card API has no card and caps to register again.")
        // The Vault's profile holds the provider's card id, and the caps it was set with.
        await kit.flowsFor().registerAgain(vaultIndex, card.id, {
          perTxnCents: BigInt(caps.perPurchase),
          perDayCents: BigInt(caps.perDay),
          cards: [card.providerCardId],
        })
        await read(kit)
      }),
  }
  return flow
}
