import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  cardFastWithdrawalBytes,
  assertCardFinalityIdentity,
  verifyCardFinality,
  type CardFinalityConfig,
  decodeCardFastWithdrawal,
  type CardFastWithdrawalExecution,
} from "@obsidion/sdk/card"
import {
  cardBase64,
  cardDecodeBase64,
  cardWithdrawalOperationSchema,
  loadRecords,
  memoryStore,
  toFailure,
  WalletError,
  type CardCommand,
  type CardCommandEvent,
  type Failure,
} from "@obsidion/front-core/headless"
import type { CardFlowDeps } from "./cardFlow"

type SubmissionOptions = NonNullable<
  Parameters<CardFastWithdrawalExecution["submit"]>[0]["sendOptions"]
>
export interface CardWithdrawalFlowDeps extends CardFlowDeps {
  vaultId: string
  controller: AztecAddress
  execution: Pick<CardFastWithdrawalExecution, "createIntent" | "verifyApproval" | "submit">
  finality: CardFinalityConfig
}
export interface CardWithdrawalFlowState {
  phase:
    | "idle"
    | "preparing"
    | "waitingApproval"
    | "ready"
    | "unknown"
    | "submitted"
    | "included"
    | "delivered"
    | "refused"
  requestRef?: string
  operation?: string
  operationStatus?: string
  txHash?: string
  failure?: Failure
}

const operationId = (id: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
    throw new WalletError("card.requestFailed")
  return id
}

/** One exact gateway request and one durable chain attempt. A restart observes; it never resends a chain attempt. */
export function openCardWithdrawalFlow(deps: CardWithdrawalFlowDeps) {
  const state = memoryStore<CardWithdrawalFlowState>({ phase: "idle" })
  let signal: AbortSignal | undefined
  let active: string | undefined
  let busy = false
  const save = async (id: string, event: CardCommandEvent) => {
    try {
      return await deps.commands.apply(id, event)
    } catch (error) {
      if (
        error instanceof WalletError &&
        ["card.intentConflict", "card.storageUnavailable"].includes(error.code)
      )
        throw error
      throw new WalletError("card.storageUnavailable", undefined, { cause: error })
    }
  }
  const path = `/card/vaults/${operationId(deps.vaultId)}/withdrawals`
  const records = async () => {
    try {
      return await loadRecords(deps.commands.view)
    } catch (error) {
      throw new WalletError("card.storageUnavailable", undefined, { cause: error })
    }
  }
  const saved = async () => (await records()).find((command) => command.id === active)
  const display = (command: CardCommand, failure?: Failure, operationStatus?: string) => {
    const withdrawal = command.withdrawal!
    const phase =
      command.state === "refused"
        ? "refused"
        : withdrawal.stage === "waitingApproval"
        ? command.operation
          ? "waitingApproval"
          : "unknown"
        : withdrawal.stage === "preparing"
        ? "unknown"
        : withdrawal.stage
    state.set({
      phase,
      requestRef: command.id,
      operation: command.operation,
      txHash: withdrawal.txHash,
      failure,
      operationStatus,
    })
  }
  const original = (command: CardCommand) => {
    const withdrawal = command.withdrawal
    const payload = JSON.parse(
      new TextDecoder().decode(cardDecodeBase64(command.intent.payload)),
    ) as unknown
    if (
      !withdrawal ||
      withdrawal.vaultId !== deps.vaultId ||
      command.method !== "POST" ||
      command.path !== path ||
      command.intent.requestRef !== command.id ||
      !payload ||
      typeof payload !== "object" ||
      Object.keys(payload).length !== 1 ||
      !("intent" in payload) ||
      payload.intent !== withdrawal.intent
    )
      throw new WalletError("card.intentConflict")
    return decodeCardFastWithdrawal(cardDecodeBase64(withdrawal.intent))
  }
  const approval = async (command: CardCommand) => {
    if (!command.operation) return undefined
    const session = await deps.session.ready(signal)
    const operation = await deps.gateway.read(
      `/card/operations/${command.operation}`,
      session,
      cardWithdrawalOperationSchema,
      signal,
    )
    if (operation.id !== command.operation) throw new WalletError("card.intentConflict")
    if (operation.withdrawal && operation.withdrawal.intent !== command.withdrawal?.intent)
      throw new WalletError("card.intentConflict")
    display(command, undefined, operation.status)
    if (!operation.withdrawal) return undefined
    const input = {
      intent: original(command),
      keyRevision: cardDecodeBase64(operation.withdrawal.keyRevision),
      signature: cardDecodeBase64(operation.withdrawal.cosignature),
    }
    deps.execution.verifyApproval(input)
    return input
  }
  return {
    state: state.readonly,
    start(ended: AbortSignal) {
      signal = ended
    },
    async resume() {
      try {
        const command = (await records()).find(
          (record) =>
            record.withdrawal?.vaultId === deps.vaultId &&
            !["completed", "refused"].includes(record.state),
        )
        if (!command) return
        original(command)
        active = command.id
        display(command)
      } catch (error) {
        state.set({ phase: "unknown", failure: toFailure(error, "card.storageUnavailable") })
      }
    },
    async request(amount: bigint) {
      if (busy) return
      busy = true
      let prepared: CardCommand | undefined
      state.set({ phase: "preparing" })
      try {
        const unresolved = (await records()).find(
          (command) =>
            command.withdrawal?.vaultId === deps.vaultId &&
            !["completed", "refused"].includes(command.state),
        )
        if (unresolved) {
          active = unresolved.id
          display(unresolved)
          return
        }
        const withdrawal = await deps.execution.createIntent(amount, deps.controller)
        assertCardFinalityIdentity(deps.finality, withdrawal.domain)
        const canonical = cardBase64(cardFastWithdrawalBytes(withdrawal))
        const session = await deps.session.ready(signal)
        const requestRef = deps.requestRef()
        const intent = deps.gateway.signIntent(
          "POST",
          path,
          session,
          deps.signer,
          requestRef,
          { intent: canonical },
          String(Math.floor(deps.now() / 1000) + 180),
        )
        const command: CardCommand = {
          id: requestRef,
          method: "POST",
          path,
          authVersion: session.authVersion,
          intent,
          state: "prepared",
          withdrawal: { vaultId: deps.vaultId, intent: canonical, stage: "waitingApproval" },
        }
        await save(requestRef, { type: "prepare", command })
        prepared = command
        active = requestRef
        const result = await deps.gateway.submit("POST", path, session, intent, signal)
        const accepted = await save(requestRef, {
          type: "accepted",
          operation: operationId(result.operation),
        })
        if (accepted) display(accepted)
        deps.refresh()
      } catch (error) {
        let failure = toFailure(error, "card.requestFailed")
        if (prepared) {
          let command = prepared
          try {
            await save(prepared.id, { type: "unknown" })
            command = (await saved()) ?? prepared
          } catch (storageError) {
            failure = toFailure(storageError, "card.storageUnavailable")
          }
          display(command, failure)
        } else state.set({ phase: "refused", failure })
      } finally {
        busy = false
      }
    },
    async check() {
      if (busy || !active) return
      busy = true
      try {
        let command = await saved()
        if (!command?.withdrawal) return
        original(command)
        if (command.withdrawal.txHash) {
          assertCardFinalityIdentity(deps.finality, original(command).domain)
          const evidence = await verifyCardFinality(deps.finality, command.withdrawal.txHash)
          if (evidence?.mode === "finalized_l1_rpc") {
            const next = await save(command.id, {
              type: "withdrawalFinalized",
              txHash: command.withdrawal.txHash,
            })
            if (next) display(next)
          } else display(command)
          deps.refresh()
          return
        }
        if (command.withdrawal.stage !== "waitingApproval") {
          display(command)
          return
        }
        if (!command.operation) {
          if (!command.authVersion) throw new WalletError("card.intentConflict")
          const session = await deps.session.ready(signal)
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
            const refused = await save(command.id, { type: "notAccepted" })
            if (refused) display(refused)
            deps.refresh()
            return
          }
          command = await save(command.id, {
            type: "accepted",
            operation: operationId(receipt.operation),
          })
          if (!command) return
          deps.refresh()
        }
        if (await approval(command)) state.set({ ...state.get(), phase: "ready" })
      } catch (error) {
        state.set({
          ...state.get(),
          phase: "unknown",
          failure: toFailure(error, "card.requestFailed"),
        })
      } finally {
        busy = false
      }
    },
    async execute(sendOptions: SubmissionOptions) {
      if (busy || !active) return
      busy = true
      let attempted = false
      let hashBoundaryReached = false
      try {
        const command = await saved()
        if (!command?.withdrawal || command.withdrawal.stage !== "waitingApproval") return
        const approved = await approval(command)
        if (!approved || !command.operation) return
        const started = await save(command.id, {
          type: "withdrawalStart",
          operation: command.operation,
        })
        if (!started) return
        attempted = true
        state.set({ ...state.get(), phase: "preparing" })
        await deps.execution.submit({
          ...approved,
          sendOptions,
          operationId: command.id,
          onTxHash: async (txHash, metadata) => {
            hashBoundaryReached = true
            const stored = await save(command.id, {
              type: "withdrawalHash",
              txHash,
              expiresAtMs: metadata.expiresAtMs,
            })
            if (!stored) throw new WalletError("card.storageUnavailable")
          },
        })
        const submitted = await save(command.id, {
          type: "withdrawalProgress",
          stage: "submitted",
        })
        if (submitted) display(submitted)
        deps.refresh()
      } catch (error) {
        let failure = toFailure(error, "card.requestFailed")
        let command: CardCommand | undefined
        try {
          if (attempted && active)
            await save(
              active,
              hashBoundaryReached
                ? { type: "withdrawalProgress", stage: "unknown" }
                : { type: "withdrawalNotBroadcast" },
            )
          command = await saved()
        } catch (storageError) {
          failure = toFailure(storageError, "card.storageUnavailable")
        }
        if (command) display(command, failure)
        else state.set({ ...state.get(), phase: "unknown", failure })
      } finally {
        busy = false
      }
    },
  }
}
