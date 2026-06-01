/**
 * Persistent block cursor for the WS Transfer listener.
 *
 * One row per chain. Advances forward-only as the listener processes events;
 * a crash before advance results in re-delivery via the backfill path on
 * restart (at-least-once semantics — handlers must be idempotent).
 */
export interface IEventCursorStore {
  /**
   * Return the last block we've fully processed for `chainId`, or null if
   * no cursor row exists yet.
   */
  get(chainId: string): Promise<bigint | null>

  /**
   * Initialise the cursor at `block` for `chainId`. Idempotent — does
   * nothing if a row already exists.
   */
  initialize(chainId: string, block: bigint): Promise<void>

  /**
   * Atomically move the cursor forward. Only writes when `block` is greater
   * than the stored value; concurrent advancers can race safely.
   *
   * @returns the new value (or the unchanged existing value if a higher one
   *   was already stored).
   */
  advance(chainId: string, block: bigint): Promise<bigint>
}
