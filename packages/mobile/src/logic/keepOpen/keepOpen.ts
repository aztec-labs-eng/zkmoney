import type { EngineClient } from "../engineClient/engineClient.ts"
import { copy } from "./keepOpen.copy.ts"

/** What the notice needs of the native module, so a test can stand in for it. */
export interface LeaveNoticeNative {
  setLeaveNotice(title: string | null, body: string | null): Promise<void>
}

/**
 * Keeps the native leave notice armed while the page's operation reads `keep`, worded with the
 * operation's summary, and disarms it once the line turns `safe` or the operation goes. iOS posts
 * an armed notice when the app leaves the foreground. Returns the function that stops it.
 */
export function followLeaveNotice(
  engine: Pick<EngineClient, "getState" | "subscribe">,
  native: LeaveNoticeNative,
): () => void {
  let armed: string | undefined
  const read = () => {
    const operation = engine.getState()?.account?.operation
    const summary = operation?.line === "keep" ? operation.summary : undefined
    if (summary === armed) return
    armed = summary
    // Best effort: a notice that failed to arm only loses the reminder.
    void native
      .setLeaveNotice(summary ?? null, summary === undefined ? null : copy.leaveBody)
      .catch(() => {})
  }
  const stop = engine.subscribe(read)
  read()
  return stop
}
