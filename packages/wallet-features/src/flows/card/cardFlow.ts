/**
 * The Card screen's flow: the country check, the waitlist, the application, the card setup, the
 * lock, the replacement and the vault moves. The card ports do the work, and the card Queries hold
 * what the services say. The flow holds only the screen's progress and its last failure.
 */
import { memoryStore } from "@obsidion/front-core/headless"
import type { Card, CardApplication, CardPage, WaitlistRegion } from "@obsidion/front-core/headless"

/** One command of the screen, which can fail and then offer Try again. */
export type CardTask =
  | "check"
  | "waitlist"
  | "verify"
  | "apply"
  | "issue"
  | "setUp"
  | "lock"
  | "unlock"
  | "replace"
  | "deposit"
  | "withdraw"

/** Where an application stands on this screen, before the provider has it. */
export type ApplyStep = "country" | "result" | "steps" | "details"

/** A replacement this screen started: the cancelled card, then the new one and its vault. */
export interface Replacement {
  from: Card
  to?: Card
  vaultSet: boolean
}

export interface CardFlowState {
  /** The country of residence picked, ISO 3166-1 alpha-2. */
  country?: string
  /** The answer for the country checked last. */
  eligibility?: { country: string; supported: boolean }
  step: ApplyStep
  joined: boolean
  /** The zkPassport proof, in memory only. */
  proof?: unknown
  /** The phone handoff of a desktop is open. */
  handoff: boolean
  /** The command out. One runs at a time. */
  busy?: CardTask
  /**
   * The services took the application. The form waits for the next read of the application, which can take seconds,
   * and takes no second application.
   */
  submitted?: boolean
  /** Why the last command failed, until the next one starts. */
  failure?: { task: CardTask; error: unknown }
  replacement?: Replacement
}

export type CardFlowEvent =
  | { type: "pick"; country: string }
  | { type: "go"; step: ApplyStep }
  | { type: "handoff"; open: boolean }
  | { type: "start"; task: CardTask }
  | { type: "failed"; task: CardTask; error: unknown }
  | { type: "done"; task: CardTask }
  | { type: "checked"; country: string; supported: boolean }
  | { type: "verified"; proof: unknown }
  | { type: "replaced"; from: Card; to: Card }
  | { type: "dismiss" }
  /** The person leaves a replacement whose old vault holds nothing to move. */
  | { type: "endReplacement" }

export const CARD_FLOW_START: CardFlowState = { step: "country", joined: false, handoff: false }

/**
 * One command at a time, and an answer only for the command out. A failure keeps what the person
 * typed and picked.
 */
export function cardFlowTransition(s: CardFlowState, e: CardFlowEvent): CardFlowState {
  const answers = (task: CardTask) => s.busy === task
  switch (e.type) {
    case "pick":
      return s.busy ? s : { ...s, country: e.country, failure: undefined }
    case "go":
      return s.busy ? s : { ...s, step: e.step, failure: undefined, joined: false }
    case "handoff":
      return { ...s, handoff: e.open }
    case "start":
      return s.busy ? s : { ...s, busy: e.task, failure: undefined }
    case "failed":
      return answers(e.task)
        ? { ...s, busy: undefined, failure: { task: e.task, error: e.error } }
        : s
    case "done": {
      if (!answers(e.task)) return s
      const next: CardFlowState = { ...s, busy: undefined }
      if (e.task === "waitlist") return { ...next, joined: true }
      if (e.task === "apply") return { ...next, submitted: true }
      // A replacement's vault is set: only the move of the old funds is left.
      if (e.task === "setUp" && s.replacement?.to)
        return { ...next, replacement: { ...s.replacement, vaultSet: true } }
      // The old vault is empty: the replacement is over.
      if (e.task === "withdraw") return { ...next, replacement: undefined }
      return next
    }
    case "checked":
      return answers("check") && s.country === e.country
        ? {
            ...s,
            busy: undefined,
            eligibility: { country: e.country, supported: e.supported },
            step: "result",
          }
        : s
    case "verified":
      return answers("verify")
        ? { ...s, busy: undefined, proof: e.proof, step: "details", handoff: false }
        : s
    case "replaced":
      return answers("replace")
        ? { ...s, busy: undefined, replacement: { from: e.from, to: e.to, vaultSet: false } }
        : s
    case "dismiss":
      return s.busy ? s : { ...s, failure: undefined }
    case "endReplacement":
      return s.busy ? s : { ...s, replacement: undefined, failure: undefined }
  }
}

/** The fields of an application that the person types. */
export type CardDetails = Omit<CardApplication, "proof">

export interface CardFlowDeps {
  card: CardPage
}

/** The flow of one Card screen. A command's answer after the screen goes is dropped. */
export function openCardFlow({ card }: CardFlowDeps) {
  const state = memoryStore<CardFlowState>(CARD_FLOW_START)
  const dispatch = (e: CardFlowEvent) => state.set(cardFlowTransition(state.get(), e))
  let screen: AbortSignal | undefined
  const gone = () => screen?.aborted === true

  /**
   * Runs `work` as `task`: nothing when another command is out, and its answer only while the screen
   * shows. True when `work` ran and succeeded.
   */
  async function run<T>(
    task: CardTask,
    work: (signal: AbortSignal | undefined) => Promise<T>,
    answer: (value: T) => CardFlowEvent = () => ({ type: "done", task }),
  ): Promise<boolean> {
    const before = state.get()
    dispatch({ type: "start", task })
    if (state.get() === before) return false
    try {
      const value = await work(screen)
      if (!gone()) dispatch(answer(value))
      return true
    } catch (error) {
      if (!gone()) dispatch({ type: "failed", task, error })
      return false
    }
  }
  const cardholder = (signal?: AbortSignal) => card.cardholder.ready(signal)
  const vaults = (signal?: AbortSignal) => card.vaults.ready(signal)
  /** Reads a card's figures again after a command changed them. */
  const reread = (cardId: string) => {
    card.vault(cardId).refresh()
    card.transactions(cardId).refresh()
  }

  const setUp = (cardId: string) =>
    run("setUp", async (signal) => {
      await (await vaults(signal)).setUp(cardId)
      card.vault(cardId).refresh()
    })

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      screen = signal
    },
    pick: (country: string) => dispatch({ type: "pick", country }),
    go: (step: ApplyStep) => dispatch({ type: "go", step }),
    closeHandoff: () => dispatch({ type: "handoff", open: false }),
    dismiss: () => dispatch({ type: "dismiss" }),
    async check() {
      const country = state.get().country
      if (!country) return
      await run(
        "check",
        async (signal) => (await cardholder(signal)).isEligible(country),
        (supported) => ({ type: "checked", country, supported }),
      )
    },
    joinWaitlist: (email: string, region: WaitlistRegion) =>
      run("waitlist", async (signal) => (await cardholder(signal)).joinWaitlist(email, region)),
    /** A phone runs zkPassport. A desktop shows the phone handoff, and the application's poll ends it. */
    async verify(phone: boolean) {
      if (!phone) return dispatch({ type: "handoff", open: true })
      await run(
        "verify",
        async (signal) => (await card.identity.ready(signal)).proof(signal),
        (proof) => ({ type: "verified", proof }),
      )
    },
    submit: (details: CardDetails) =>
      run("apply", async (signal) => {
        await (await cardholder(signal)).apply({ ...details, proof: state.get().proof })
        card.application.refresh()
      }),
    issue: () =>
      run("issue", async (signal) => {
        await (await cardholder(signal)).issueCard()
        card.cards.refresh()
      }),
    setUp,
    setLock: (cardId: string, locked: boolean) =>
      run(locked ? "lock" : "unlock", async (signal) => {
        const service = await cardholder(signal)
        await (locked ? service.lock(cardId) : service.unlock(cardId))
        card.cards.refresh()
      }),
    /** Replaces the card, then sets up the new card's vault. A failed setup offers Try again. */
    async replace(from: Card) {
      await run(
        "replace",
        async (signal) => {
          const to = await (await cardholder(signal)).replace(from.cardId)
          card.cards.refresh()
          return to
        },
        (to) => ({ type: "replaced", from, to }),
      )
      const to = state.get().replacement?.to
      if (to) await setUp(to.cardId)
    },
    endReplacement: () => dispatch({ type: "endReplacement" }),
    deposit: (cardId: string, amount: bigint) =>
      run("deposit", async (signal) => {
        await (await vaults(signal)).deposit(cardId, amount)
        reread(cardId)
      }),
    withdraw: (cardId: string, amount: bigint) =>
      run("withdraw", async (signal) => {
        await (await vaults(signal)).withdraw(cardId, amount)
        reread(cardId)
      }),
  }
}

export type CardFlow = ReturnType<typeof openCardFlow>
