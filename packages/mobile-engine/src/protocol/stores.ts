// The Stores the app reads and the actions it calls by name (docs/mobile/README.md, "The bridge").

/**
 * A user transaction's Operation, as the app reads it: front-core's `OperationRecord`, with the
 * fields a screen draws. The page checks that its records fit this type.
 */
export interface OperationView {
  operationId: string
  flow: string
  summary: string
  state: "local" | "sent" | "settled" | "failed"
  background?: boolean
  startedAt: number
  txHash?: string
  failure?: { code: string }
  endedAt?: number
}

/** A persistent Store's records, as front-core's `RecordSet`. */
export interface RecordsView<R> {
  readonly records: readonly R[]
  readonly loaded: boolean
  readonly failed: boolean
}

/** Each Store the app can subscribe to, by name, with the value it holds. */
export interface BridgedStores {
  /** The account's Operations, as the web's notifications panel reads them. */
  operations: RecordsView<OperationView>
  /** The account's Operations still running, this page's or an earlier page's. */
  running: readonly OperationView[]
}

export type StoreName = keyof BridgedStores

/** A batch of changed values, by the subscription id the app chose. */
export type StoreValues = Record<string, unknown>

export interface StoreRequests {
  /** The page posts the Store's value now, and again after each change. */
  storeSubscribe: { params: { id: string; store: StoreName }; result: null }
  storeUnsubscribe: { params: { id: string }; result: null }
}

/** Each flow the app runs by name, with its params and what it resolves with. */
export interface BridgedActions {
  /** wallet-features' `sendToContact`. It resolves once the transaction is in a block. */
  sendToContact: {
    params: { tag: string; amount: string; note?: string }
    result: { txHash: string }
  }
}
