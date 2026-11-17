/** The transaction the page proves now, for the app's keep-open notice. */

/**
 * `keep` while closing the app, switching apps or locking the phone would lose the transaction;
 * `safe` for a moment once its hash is saved, when the chain decides it and the app may close.
 */
export type OperationLine = "keep" | "safe"

/** The page sends no words for it: the app words each flow and line. */
export interface EngineOperation {
  id: string
  /** front-core's flow, such as `send`, `paylink-create` or `withdraw`. */
  flow: string
  /** One line naming the transaction, such as "$5 to @bob". */
  summary: string
  line: OperationLine
}
