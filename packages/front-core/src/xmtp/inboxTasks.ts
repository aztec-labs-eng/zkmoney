import { task, within, type Task } from "../engine/runtime/runtime"
import type { Backoff, Service } from "../engine/runtime/service"
import type { ReadonlyStore } from "../engine/store/store"
import type { XmtpInboxReceiverDriver } from "./inboxDriver"

/** The cheap probe's cadence: one batched sync of unread conversations, then a local read. */
export const INBOX_PROBE_MS = 5_000

/**
 * The full network sweep's cadence. It is the unconditional correctness net, so it bounds how long
 * a message the probe's unread discovery misses can wait.
 */
export const INBOX_SWEEP_MS = 2 * 60_000

/** A message stream that closes opens again after this. */
const INBOX_REOPEN_MS = 5_000

/** A driver that fails to build, or a stream that fails to open, tries again after this, doubling. */
export const INBOX_BACKOFF: Backoff = { baseMs: 5_000, maxMs: 300_000 }

/**
 * The inbox's Tasks over its driver. `xmtpStream` holds the message stream until it closes and
 * opens another 5 s later, or backs off while one fails to open. The probe and the full sweep keep
 * reading meanwhile. All three pause while the page is hidden, the Runtime's default. `when`, where
 * given, holds all three until it reads true.
 */
export function inboxTasks(
  driver: Service<Pick<XmtpInboxReceiverDriver, "stream" | "probeOnce" | "pollOnce">>,
  when?: ReadonlyStore<boolean>,
): Task[] {
  const gate = when ? { when } : {}
  return [
    task("xmtpStream", {
      needs: { driver },
      ...gate,
      every: INBOX_REOPEN_MS,
      backoff: INBOX_BACKOFF,
      run: ({ driver, signal }) => within(driver.stream(signal), "xmtp stream", { signal }),
    }),
    task("xmtpProbe", {
      needs: { driver },
      ...gate,
      every: INBOX_PROBE_MS,
      run: ({ driver, signal }) => within(driver.probeOnce(), "xmtp probe", { signal }),
    }),
    task("xmtpSweep", {
      needs: { driver },
      ...gate,
      every: INBOX_SWEEP_MS,
      run: ({ driver, signal }) => within(driver.pollOnce(), "xmtp sweep", { signal }),
    }),
  ]
}
