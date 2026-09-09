/**
 * The scan lane's composition root: the one file that names another lane.
 *
 * Everything under src/gmail and src/scan takes its dependencies as arguments, so `src/auth` and
 * `src/store` are resolved here and nowhere else. The port types in ports.ts and the store's
 * `ScanStoreView` are declared independently on purpose — the assignment below is where structural
 * typing checks that the two lanes still agree, and it is the only place that can break when one
 * of them moves.
 *
 * mail-core is the exception: it is a separate library that does not exist yet, so it arrives as an
 * argument rather than an import. Nothing here would change when it ships beyond the caller passing
 * its implementation of `MailCoreOps`.
 */

import type { Pool } from "pg"

import { getAccessToken } from "../auth/index.js"
import { createScanStore } from "../store/index.js"

import { GmailClient } from "../gmail/client.js"
import { RateBudget } from "../gmail/rateBudget.js"
import type { ScanConfig } from "./config.js"
import { jsonReporter, type ScanReporter } from "./events.js"
import type { MailCoreOps } from "./mailCoreOps.js"
import type { MailboxReader, ScanStore } from "./ports.js"
import { runTenantScan } from "./scanner.js"
import { startScanRunner, type RunnerTenant, type ScanRunner } from "./runner.js"

export interface ScannerServiceDeps {
  pool: Pool
  config: ScanConfig
  /** mail-core's implementation. Supplied by the caller until the library is a resolvable import. */
  mail: MailCoreOps
  report?: ScanReporter
  /** Token source, overridable in tests. Production reads it from the auth lane. */
  accessToken?: (tenantId: string) => Promise<string>
  /** Overridden in tests; production builds one Gmail client per tenant per cycle. */
  readerFor?: (tenant: RunnerTenant) => MailboxReader
}

export function createScannerService(deps: ScannerServiceDeps): ScanRunner {
  const report = deps.report ?? jsonReporter
  const accessToken = deps.accessToken ?? getAccessToken
  // The seam. If the store lane's view and this lane's port drift apart, it fails here.
  const store: ScanStore & { listActiveTenants: () => Promise<RunnerTenant[]> } = createScanStore(
    deps.pool,
  )

  const readerFor =
    deps.readerFor ??
    ((tenant: RunnerTenant) =>
      new GmailClient({
        tenantId: tenant.tenantId,
        getAccessToken: accessToken,
        // Per tenant, because Gmail meters per user. One shared budget would let the busiest
        // mailbox spend everyone else's headroom.
        budget: new RateBudget(),
        userId: tenant.mailbox,
        onEvent: (event) => report.emit(event),
      }))

  return startScanRunner({
    listTenants: () => store.listActiveTenants(),
    scanTenant: (tenant) =>
      runTenantScan(tenant, {
        reader: readerFor(tenant),
        mail: deps.mail,
        store,
        config: deps.config,
        report,
      }),
    intervalMs: deps.config.intervalMs,
    concurrency: deps.config.tenantConcurrency,
    report,
  })
}
