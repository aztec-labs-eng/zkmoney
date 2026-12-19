import {
  cardFlowTransition,
  type CardFlowState,
  type CardFlowEvent,
  type CardPanel,
} from "../../card/cardFlowState"
import {
  loadRecords,
  cardOperationStatusSchema,
  toFailure,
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
  refresh(): void
}
const outcome = (status: string) =>
  ["confirmed", "complete"].includes(status)
    ? ("completed" as const)
    : ["rejected", "cancelled"].includes(status)
    ? ("refused" as const)
    : undefined

/** Exact request receipts resolve uncertainty. A newer control revision never identifies this request. */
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
      try {
        const records = await loadRecords(deps.commands.view)
        const unresolved = records.find(
          (command) => !command.withdrawal && !["completed", "refused"].includes(command.state),
        )
        if (unresolved)
          dispatch({ type: "restore", requestRef: unresolved.id, operation: unresolved.operation })
      } catch (error) {
        throw new WalletError("card.storageUnavailable", undefined, { cause: error })
      }
    },
    async submit(method: "POST" | "PUT", path: string, payload: unknown) {
      const deps = dependencies()
      if (!deps || state.get().phase !== "idle") return
      const requestRef = deps.requestRef()
      dispatch({ type: "submit", requestRef })
      let prepared = false
      try {
        const session = await deps.session.ready(signal)
        const intent = deps.gateway.signIntent(
          method,
          path,
          session,
          deps.signer,
          requestRef,
          payload,
          String(Math.floor(deps.now() / 1000) + 180),
        )
        const command: CardCommand = {
          id: requestRef,
          method,
          path,
          authVersion: session.authVersion,
          intent,
          state: "prepared",
        }
        try {
          await deps.commands.apply(requestRef, { type: "prepare", command })
        } catch (error) {
          if (
            error instanceof WalletError &&
            ["card.intentConflict", "card.storageUnavailable"].includes(error.code)
          )
            throw error
          throw new WalletError("card.storageUnavailable", undefined, { cause: error })
        }
        prepared = true
        const result = await deps.gateway.submit(method, path, session, intent, signal)
        await deps.commands.apply(requestRef, { type: "accepted", operation: result.operation })
        dispatch({ type: "accepted", requestRef, operation: result.operation })
        deps.refresh()
      } catch (error) {
        if (prepared) {
          try {
            await deps.commands.apply(requestRef, { type: "unknown" })
          } catch (storageError) {
            dispatch({
              type: "outcome",
              requestRef,
              phase: "unknown",
              failure: toFailure(storageError, "card.storageUnavailable"),
            })
            return
          }
        }
        dispatch({
          type: "outcome",
          requestRef,
          phase: prepared ? "unknown" : "refused",
          failure: toFailure(error, "card.requestFailed"),
        })
      }
    },
    async check() {
      const deps = dependencies()
      const current = state.get()
      if (!deps || !current.requestRef) return
      try {
        const session = await deps.session.ready(signal)
        let operation = current.operation
        let status: string
        if (!operation) {
          const records = await loadRecords(deps.commands.view)
          const command = records.find((saved) => saved.id === current.requestRef)
          if (!command?.authVersion) throw new WalletError("card.intentConflict")
          const receipt = await deps.gateway.resolve(
            {
              method: command.method,
              path: command.path,
              authVersion: command.authVersion,
              intent: command.intent,
            },
            session,
            signal,
          )
          if (receipt.kind === "unresolved") return
          if (receipt.kind === "not_accepted") {
            await deps.commands.apply(current.requestRef, { type: "notAccepted" })
            dispatch({ type: "outcome", requestRef: current.requestRef, phase: "refused" })
            deps.refresh()
            return
          }
          operation = receipt.operation
          status = receipt.status
          await deps.commands.apply(current.requestRef, { type: "accepted", operation })
          dispatch({ type: "accepted", requestRef: current.requestRef, operation })
          deps.refresh()
        } else {
          const result = await deps.gateway.read(
            `/card/operations/${operation}`,
            session,
            cardOperationStatusSchema,
            signal,
          )
          status = result.status
        }
        const phase = outcome(status)
        if (!phase) return
        await deps.commands.apply(current.requestRef, { type: "resolved", operation, state: phase })
        dispatch({ type: "outcome", requestRef: current.requestRef, phase })
        deps.refresh()
      } catch (error) {
        dispatch({
          type: "outcome",
          requestRef: current.requestRef,
          phase: "unknown",
          failure: toFailure(error, "card.requestFailed"),
        })
      }
    },
  }
}
