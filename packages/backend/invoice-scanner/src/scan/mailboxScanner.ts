/**
 * The scan loop behind the `MailboxScanner` seam the digest API calls.
 *
 * The adapter exists for one reason: that interface promises a cursor and uses a throw to mark a
 * scan failed, while `scanTenant` reports the failure in its result. A first scan that never
 * produced a cursor is the case where the two differ.
 */

import type { MailboxScanner } from "../mailCore.js"
import { runTenantScan, scanTenant, type ScanDeps } from "./scanner.js"

export function createMailboxScanner(deps: ScanDeps): MailboxScanner {
  return {
    async scan(input) {
      const outcome = await scanTenant(input, deps)
      if (outcome.historyId === null) {
        throw new Error(
          `scan of ${input.mailbox} produced no cursor: ${outcome.counts.fetchFailures} fetch failures`,
        )
      }
      return { invoices: outcome.invoices, historyId: outcome.historyId }
    },
  }
}

export { runTenantScan }
