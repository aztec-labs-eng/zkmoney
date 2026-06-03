/**
 * Production wiring for WalletStateArchiveService (Unit 8).
 *
 * Builds the concrete ports (the WalletStateSource over the real front-core
 * store singletons, the iCloud capability, file IO, key derivation, and the
 * per-env restore-decision gate) from the real singletons and injects them into
 * the pure orchestrator. Kept separate from WalletStateArchiveService.ts so the
 * service stays unit-testable without importing react-native-fs / the native
 * iCloud module. This thin glue is validated on-device, not in CI.
 *
 * Mirrors `xmtpArchiveServiceWiring.ts`.
 */

import RNFS from "react-native-fs"
import {
  AccountStorage,
  ContactStorage,
  DepositStorage,
  NetworkStorage,
  TransactionStorage,
  WithdrawalStorage,
  type KnownDerivedKeyDomain,
} from "@obsidion/front-core"
import type { AlphaAuthService } from "@obsidion/sdk"

import { ICloudBackup } from "../../../modules/icloud-backup"
import { asyncStorageAdapter } from "../../platform/adapters"
import { MobileAlphaAuthService } from "../../platform/passkey/MobileAlphaAuthService"
import { WalletStateArchiveService, type WalletStateArchiveDeps } from "./WalletStateArchiveService"
import { WalletStateSourceImpl, type WalletStateSourceStores } from "./WalletStateSource"
import { RestoreDecisionStore } from "./RestoreDecisionStore"

const WALLET_STATE_DOMAIN: KnownDerivedKeyDomain = "wallet-state"

/** The deps the production wiring derives itself — not overridable by callers. */
type WiredDeps = "source" | "deriveStateKey" | "hasDecidedRestore"

export function createWalletStateArchiveService(
  authService: Pick<AlphaAuthService, "getDerivedKey">,
  deps: Partial<Omit<WalletStateArchiveDeps, WiredDeps>> = {},
): WalletStateArchiveService {
  // The front-core store singletons are initialized at boot (`app/_layout.tsx`),
  // so `.get()` returns the existing instances backed by the shared
  // `asyncStorageAdapter`. They satisfy the narrow structural ports directly:
  // Contact/Transaction expose `getEntries`+`importEntries` / `getTransactions`+
  // `importRows`; Deposit/Withdrawal expose `load`+`listTerminal`+
  // `insertIfAbsent`+`get`; Account exposes `getAccount`+`updateAccount`; and
  // `NetworkStorage.getNetwork()` returns a `NetworkConfig` (a superset of the
  // `{ type, name }` the `NetworkSource` port reads).
  const stores: WalletStateSourceStores = {
    contacts: ContactStorage.get(),
    transactions: TransactionStorage.get(),
    deposits: DepositStorage.get(),
    withdrawals: WithdrawalStorage.get(),
    account: AccountStorage.get(),
    network: NetworkStorage.get(),
  }
  const source = new WalletStateSourceImpl(stores)

  // The fresh-device gate (R6) is keyed by the same stable env the source uses
  // for the object name (`NetworkStorage.getNetwork().type`, matching
  // `WalletStateSourceImpl.env()`), so a decision is scoped per L2 network.
  const restoreDecisionStore = new RestoreDecisionStore(asyncStorageAdapter)
  const hasDecidedRestore = async (): Promise<boolean> => {
    const env = (await NetworkStorage.get().getNetwork()).type
    return restoreDecisionStore.isDecided(env)
  }

  // Carried for port parity with the XMTP wiring. The wallet-state flow never
  // touches a temp file (the bundle is small JSON sealed in-memory and read
  // straight from iCloud), but the deps shape includes `fileIO`.
  const fileIO = {
    tempArchivePath: () => `${RNFS.TemporaryDirectoryPath}/wallet-state-archive-${Date.now()}.bin`,
    readBase64: (path: string) => RNFS.readFile(path, "base64"),
    writeBase64: (path: string, base64: string) => RNFS.writeFile(path, base64, "base64"),
    remove: (path: string) => RNFS.unlink(path),
  }

  return new WalletStateArchiveService({
    source,
    icloud: ICloudBackup,
    fileIO,
    deriveStateKey: () => authService.getDerivedKey(WALLET_STATE_DOMAIN),
    hasDecidedRestore,
    ...deps,
  })
}

let sharedService: WalletStateArchiveService | null = null

/**
 * Process-wide WalletStateArchiveService. Using a singleton (not a per-component
 * `useMemo`) keeps the service's single-flight guard (R4) effective across
 * Settings-screen remounts — a remount must not be able to start a second
 * concurrent backup/restore against the same iCloud container.
 */
export function getWalletStateArchiveService(): WalletStateArchiveService {
  if (!sharedService) sharedService = createWalletStateArchiveService(MobileAlphaAuthService.get())
  return sharedService
}
