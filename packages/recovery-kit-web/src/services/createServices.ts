import { MockConnectService } from "./mock/MockConnectService"
import { MockManifestService } from "./mock/MockManifestService"
import { MockScanService } from "./mock/MockScanService"
import {
  MockBalancesService,
  MockDepositsService,
  MockPaylinksService,
  MockWithdrawalsService,
} from "./mock/MockAssetServices"
import { MockAccountsService } from "./mock/MockAccountsService"
import { MockDiagnosticsService } from "./mock/MockDiagnosticsService"
import { MockSubmissionService } from "./mock/MockSubmissionService"
import { MockSubmissionWalletService } from "./mock/MockSubmissionWalletService"
import { MockStore } from "./mock/store"
import type { AppServices } from "./types"

/**
 * Builds the app's service graph. Everything is mock-backed; real implementations replace
 * classes here (per service or wholesale) without touching any consumer.
 */
export function createServices(): AppServices {
  const store = new MockStore()
  const manifest = new MockManifestService(store)
  return {
    connect: new MockConnectService(),
    manifest,
    scan: new MockScanService(store, manifest),
    deposits: new MockDepositsService(store),
    withdrawals: new MockWithdrawalsService(store),
    balances: new MockBalancesService(store, manifest),
    paylinks: new MockPaylinksService(store),
    accounts: new MockAccountsService(),
    submission: new MockSubmissionService(store, manifest),
    submissionWallet: new MockSubmissionWalletService(store),
    diagnostics: new MockDiagnosticsService(),
  }
}
