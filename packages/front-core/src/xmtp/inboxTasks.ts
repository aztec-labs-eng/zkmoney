import { task, within, type Task } from "../engine/runtime/runtime"
import type { Backoff, Service } from "../engine/runtime/service"
import type { ReadonlyStore } from "../engine/store/store"
import type { XmtpInboxReceiverDriver } from "./inboxDriver"

export const INBOX_PROBE_MS = 5_000

export const INBOX_SWEEP_MS = 2 * 60_000

const INBOX_REOPEN_MS = 5_000

export const INBOX_BACKOFF: Backoff = { baseMs: 5_000, maxMs: 300_000 }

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
