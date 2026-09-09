/**
 * The periodic multi-tenant loop.
 *
 * Two properties matter and everything here serves one of them. A tenant that throws must not take
 * the cycle down with it, because one lapsed OAuth grant would otherwise stop every other business
 * being scanned. And a cycle that runs long must not overlap its successor, because two scans of
 * one mailbox would walk the same history window and race each other's cursor writes.
 */

import { jsonReporter, type ScanReporter } from "./events.js"

export interface RunnerTenant {
  tenantId: string
  mailbox: string
}

export interface RunnerDeps {
  /** Read every cycle, so a tenant added between cycles is picked up without a restart. */
  listTenants: () => Promise<RunnerTenant[]>
  scanTenant: (tenant: RunnerTenant) => Promise<unknown>
  intervalMs: number
  concurrency: number
  report?: ScanReporter
  setTimer?: typeof setInterval
  clearTimer?: typeof clearInterval
}

export interface ScanRunner {
  /** One pass over every tenant. Resolves when the pass is done; never rejects. */
  runOnce: () => Promise<void>
  stop: () => Promise<void>
}

async function inPool<T>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]
      if (item !== undefined) await run(item)
    }
  })
  await Promise.all(workers)
}

export function startScanRunner(deps: RunnerDeps): ScanRunner {
  const report = deps.report ?? jsonReporter
  const setTimer = deps.setTimer ?? setInterval
  const clearTimer = deps.clearTimer ?? clearInterval

  let inFlight: Promise<void> | null = null
  let stopped = false

  const runOnce = async (): Promise<void> => {
    // A cycle still running when the next tick arrives is joined, not started again.
    if (inFlight) return inFlight
    const pass = (async () => {
      let tenants: RunnerTenant[]
      try {
        tenants = await deps.listTenants()
      } catch (error) {
        report.emit({ event: "scan.aborted", tenantId: "*", error: String(error) })
        return
      }

      await inPool(tenants, deps.concurrency, async (tenant) => {
        if (stopped) return
        try {
          await deps.scanTenant(tenant)
        } catch (error) {
          // Already reported with its detail by the scan itself; swallowed here so the pool keeps
          // going. A rejected worker would abandon the tenants behind it in the queue.
          report.emit({
            event: "scan.aborted",
            tenantId: tenant.tenantId,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      })
    })()
    inFlight = pass.finally(() => {
      inFlight = null
    })
    return inFlight
  }

  const timer = setTimer(() => void runOnce(), deps.intervalMs)
  // Never the reason the process stays alive.
  timer.unref?.()

  return {
    runOnce,
    stop: async () => {
      stopped = true
      clearTimer(timer)
      await inFlight?.catch(() => undefined)
    },
  }
}
