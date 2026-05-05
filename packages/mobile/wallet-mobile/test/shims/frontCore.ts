function unsupportedFrontCoreExport(name: string): never {
  throw new Error(
    `@obsidion/front-core test shim does not provide ${name}. ` +
      "Mock it in the test or move the test to a build-backed integration suite.",
  )
}

export type { IStorageAdapter } from "../../../../front-core/src/core/storages/adapter"

export { ContactStorage } from "../../../../front-core/src/core/storages/ContactStorage"
export type { Contact } from "../../../../front-core/src/core/storages/ContactStorage"

export { TagService } from "../../../../front-core/src/core/services/TagService"
export type {
  TagLookupResult,
  TagResolveResult,
  TagRetiredResult,
} from "../../../../front-core/src/core/services/TagService"

export {
  normalizeTag,
  validateTag,
} from "../../../../front-core/src/utils/normalizeTag"

export { DepositStorage } from "../../../../front-core/src/core/services/deposits/DepositStorage"
export type {
  DepositPhase,
  DepositRecord,
} from "../../../../front-core/src/core/services/deposits/DepositStorage"

export {
  DepositTrackingService,
} from "../../../../front-core/src/core/services/deposits/DepositTrackingService"
export type {
  DepositFundingWalletContact,
  DepositTrackingServiceOptions,
  TrackOptions,
} from "../../../../front-core/src/core/services/deposits/DepositTrackingService"

export {
  registerAwaitingFundsDeposit,
} from "../../../../front-core/src/core/services/deposits/registerDeposit"
export type {
  RegisterDepositConfig,
  RegisterDepositOptions,
} from "../../../../front-core/src/core/services/deposits/registerDeposit"

export {
  stallL1PendingDepositAfterReceiptFailure,
  waitForDepositL1Receipt,
} from "../../../../front-core/src/core/services/deposits/l1ReceiptWatcher"
export type {
  L1ReceiptPublicClient,
  L1ReceiptWatcherConfig,
} from "../../../../front-core/src/core/services/deposits/l1ReceiptWatcher"

export { RecordStorage } from "../../../../front-core/src/core/services/bridge/RecordStorage"
export type {
  RecordStorageOptions,
} from "../../../../front-core/src/core/services/bridge/RecordStorage"

export {
  WITHDRAWAL_TERMINAL_PHASES,
} from "../../../../front-core/src/core/services/bridge/types"
export type {
  WithdrawalPhase,
  WithdrawalProvenance,
  WithdrawalRecord,
} from "../../../../front-core/src/core/services/bridge/types"

export { WithdrawalStorage } from "../../../../front-core/src/core/services/bridge/WithdrawalStorage"
export {
  WithdrawalTrackingService,
} from "../../../../front-core/src/core/services/bridge/WithdrawalTrackingService"
export type {
  WithdrawalTrackingServiceOptions,
} from "../../../../front-core/src/core/services/bridge/WithdrawalTrackingService"

export {
  ActivityFeed,
  BridgeActivityFeed,
  bridgeItemEndTime,
  bridgeItemStartTime,
  isBridgeActivityItem,
  itemEndTime,
  itemStartTime,
  itemWalletAddress,
  itemWalletProvider,
} from "../../../../front-core/src/core/services/bridge/BridgeActivityFeed"
export type {
  ActivityItem,
  BridgeActivityItem,
  BridgeItem,
  TransferActivityItem,
} from "../../../../front-core/src/core/services/bridge/BridgeActivityFeed"

export {
  bridgeGroupKey,
  groupBridgeHistory,
} from "../../../../front-core/src/core/services/bridge/groupBridgeHistory"
export type {
  BridgeGroup,
  GroupProvenance,
} from "../../../../front-core/src/core/services/bridge/groupBridgeHistory"

export { ZkJwtStorage } from "../../../../front-core/src/core/services/zkJwt/ZkJwtStorage"
export type {
  ProofBundle,
  ZkJwtCacheMetadata,
  ZkJwtState,
} from "../../../../front-core/src/core/services/zkJwt/ZkJwtStorage"
export type {
  IZkJwtProver,
  ZkJwtProofResult,
} from "../../../../front-core/src/core/services/zkJwt/IZkJwtProver"
export type {
  IZkJwtRegistryCheck,
} from "../../../../front-core/src/core/services/zkJwt/IZkJwtRegistryCheck"
export type {
  CachedZkProof,
  ZkJwtCallbacks,
  ZkJwtProgress,
  ZkJwtServiceDeps,
} from "../../../../front-core/src/core/services/zkJwt/ZkJwtService"

export type {
  Account,
  AccountState,
  AddressEntry,
  AddressEntryAvatar,
  AddressEntryL1Wallet,
  AddressKind,
  L1WalletContactProvenance,
  SignKeyConfig,
  WebAuthnData,
} from "../../../../front-core/src/types/account"
export type { Token, Asset, TokenInTxService } from "../../../../front-core/src/types/tokens"
export type { Transaction } from "../../../../front-core/src/types/transactions"

export class ZkJwtService {
  constructor() {
    unsupportedFrontCoreExport("ZkJwtService")
  }
}

export const AccountStorage = {
  get: () => unsupportedFrontCoreExport("AccountStorage"),
}

export const AddressBookStorage = {
  get: () => unsupportedFrontCoreExport("AddressBookStorage"),
  resetForTests: () => undefined,
}

export class TestAlphaAuthService {
  constructor() {
    unsupportedFrontCoreExport("TestAlphaAuthService")
  }
}

export class TransactionService {
  static get(): never {
    return unsupportedFrontCoreExport("TransactionService")
  }
}

export const ASSET_CONSTANTS = {}

export function getEstTime(): never {
  return unsupportedFrontCoreExport("getEstTime")
}

export function useAccountContext(): never {
  return unsupportedFrontCoreExport("useAccountContext")
}

export function useAssetContext(): never {
  return unsupportedFrontCoreExport("useAssetContext")
}

export function useAztecContext(): never {
  return unsupportedFrontCoreExport("useAztecContext")
}

export function useContractServiceContext(): never {
  return unsupportedFrontCoreExport("useContractServiceContext")
}

export function useFaucetFlow(): never {
  return unsupportedFrontCoreExport("useFaucetFlow")
}

export function usePaylink(): never {
  return unsupportedFrontCoreExport("usePaylink")
}

export function usePaylinkEmail(): never {
  return unsupportedFrontCoreExport("usePaylinkEmail")
}

export function usePaylinkRegistryContext(): never {
  return unsupportedFrontCoreExport("usePaylinkRegistryContext")
}
