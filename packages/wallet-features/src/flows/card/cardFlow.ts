import {
  cardFlowTransition,
  type CardFlowState,
  type CardFlowEvent,
  type CardPanel,
} from "../../card/cardFlowState"
import {
  loadRecords,
  cardOperationStatusSchema,
  WalletError,
  type Service,
  memoryStore,
  type CardCommand,
  type createCardCommands,
  type createCardGateway,
  type CardSession,
  type CardSigner,
} from "@obsidion/front-core/headless"

export interface CardFlowDeps {
  gateway: ReturnType<typeof createCardGateway>
  session: Service<CardSession>
  signer: CardSigner
  commands: ReturnType<typeof createCardCommands>
  now(): number
  requestRef(): string
}
/** Each mutation saves its exact intent before HTTP. Pending never means final funds. */
export function openCardFlow(input?: CardFlowDeps | (() => CardFlowDeps | undefined)) {
  const state = memoryStore<CardFlowState>({ panel: "overview", phase: "idle" })
  const dispatch = (event: CardFlowEvent) => state.set(cardFlowTransition(state.get(), event))
  const dependencies = () => (typeof input === "function" ? input() : input)
  let signal: AbortSignal | undefined
  return {
    state: state.readonly,
    start(ended: AbortSignal) {
      signal = ended
    },
    open(panel: CardPanel) {
      dispatch({ type: "open", panel })
    },
    async resume() {
      const deps = dependencies()
      if (!deps) return
      const records = await loadRecords(deps.commands.view)
      const unresolved = records.find(
        (command) => !["completed", "refused"].includes(command.state),
      )
      if (unresolved)
        dispatch({ type: "restore", requestRef: unresolved.id, operation: unresolved.operation })
    },
    async submit(method: "POST" | "PUT", path: string, payload: unknown) {
      const deps = dependencies()
      if (!deps) return
      const session = await deps.session.ready(signal)
      const requestRef = deps.requestRef()
      const before = state.get()
      dispatch({ type: "submit", requestRef })
      if (state.get() === before) return
      const expires = String(Math.floor(deps.now() / 1000) + 180)
      const intent = deps.gateway.signIntent(
        method,
        path,
        session,
        deps.signer,
        requestRef,
        payload,
        expires,
      )
      const command: CardCommand = { id: requestRef, method, path, intent, state: "prepared" }
      try {
        await deps.commands.apply(requestRef, { type: "prepare", command })
      } catch {
        dispatch({ type: "outcome", requestRef, phase: "refused" })
        return
      }
      try {
        const result = await deps.gateway.submit(method, path, session, intent, signal)
        await deps.commands.apply(requestRef, { type: "accepted", operation: result.operation })
        dispatch({ type: "accepted", requestRef, operation: result.operation })
      } catch (error) {
        const refused = error instanceof WalletError && error.code === "card.requestRefused"
        await deps.commands.apply(requestRef, { type: refused ? "notAccepted" : "unknown" })
        dispatch({ type: "outcome", requestRef, phase: refused ? "refused" : "unknown" })
      }
    },
    async check() {
      const deps = dependencies()
      const current = state.get()
      if (!deps || !current.requestRef) return
      try {
        const session = await deps.session.ready(signal)
        if (!current.operation) {
          const records = await loadRecords(deps.commands.view)
          const command = records.find((saved) => saved.id === current.requestRef)
          if (!command) return
          const found = await deps.gateway.operationFor(
            command.path,
            current.requestRef,
            session,
            signal,
          )
          await deps.commands.apply(current.requestRef, {
            type: "accepted",
            operation: found.operation,
          })
          dispatch({ type: "accepted", requestRef: current.requestRef, operation: found.operation })
          return
        }
        const result = await deps.gateway.read(
          `/card/operations/${current.operation}`,
          session,
          cardOperationStatusSchema,
          signal,
        )
        const outcome = ["confirmed", "complete"].includes(result.status)
          ? "completed"
          : ["rejected", "cancelled"].includes(result.status)
          ? "refused"
          : undefined
        if (!outcome) return
        await deps.commands.apply(current.requestRef, {
          type: "resolved",
          operation: current.operation,
          state: outcome,
        })
        dispatch({ type: "outcome", requestRef: current.requestRef, phase: outcome })
      } catch {
        dispatch({ type: "outcome", requestRef: current.requestRef, phase: "unknown" })
      }
    },
  }
}
