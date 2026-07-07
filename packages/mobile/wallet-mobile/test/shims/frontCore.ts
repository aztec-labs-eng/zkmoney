function unsupportedFrontCoreExport(name: string): never {
  throw new Error(
    `@obsidion/front-core test shim does not provide ${name}. ` +
      "Mock it in the test or move the test to a build-backed integration suite.",
  )
}

export type { IStorageAdapter } from "../../../../front-core/src/core/storages/adapter"

export { ContactStorage } from "../../../../front-core/src/core/storages/ContactStorage"

// Serverless handshake inline-CBOR codec (pure transform, no runtime deps).
export {
  CHAIN_TO_CBOR,
  FORMAT_TO_CBOR,
  KIND_TO_CBOR,
  HandshakeDecodeError,
  HandshakeEncodeError,
  decodeInline,
  encodeInline,
} from "../../../../front-core/src/core/handshake/handshakeInlineCodec"
export type {
  HandshakeInlinePacket,
  HandshakeKind,
} from "../../../../front-core/src/core/handshake/handshakeInlineCodec"

// Serverless payment-request inline-CBOR codec (pure transform, no runtime deps).
export {
  decodeRequestInline,
  encodeRequestInline,
  RequestDecodeError,
  RequestEncodeError,
} from "../../../../front-core/src/core/paymentRequest/requestInlineCodec"
export type {
  RequestInlinePacket,
} from "../../../../front-core/src/core/paymentRequest/requestInlineCodec"

// Serverless connect-back retry outbox (pure storage + flusher).
export {
  PendingConnectBackStorage,
  flushPendingConnectBacks,
} from "../../../../front-core/src/core/storages/PendingConnectBackStorage"
export type {
  ConnectBackSender,
  FlushConnectBacksOptions,
  PendingConnectBack,
} from "../../../../front-core/src/core/storages/PendingConnectBackStorage"

export { globalEventEmitter } from "../../../../front-core/src/core/services/GlobalEventEmitter"

export type {
  TokenTransaction,
  Transaction,
  PaylinkTransaction,
} from "../../../../front-core/src/types/transactions"
export type { TokenAction, TokenInTxService } from "../../../../front-core/src/types/tokens"

export { paylinkRefundEligibility } from "../../../../front-core/src/core/services/paylink/refundParamsFromRow"
export type { PaylinkRefundIneligibleReason } from "../../../../front-core/src/core/services/paylink/refundParamsFromRow"

// XMTP transfer receiver — pure type re-exports (no runtime). Adapters in
// `wallet-mobile/src/backend/xmtp/` consume these to satisfy the front-core
// pipeline contract.
export type {
  ContactsByL2,
  DeferReason,
  ITagForwardResolver,
  ITokenTransferVerifier,
  NewIncomingTokenTx,
  OffchainTransferEnvelope,
  ReceiveInput,
  ReceiveStatus,
  RejectReason,
  TransactionStoreWrites,
  TransferEventClaimsEnvelope,
  VerifiedTransferEvent,
} from "../../../../front-core/src/xmtp/receiverTypes"

export { TransferReceiver } from "../../../../front-core/src/xmtp/TransferReceiver"

export { TagService } from "../../../../front-core/src/core/services/TagService"
export type {
  TagLookupResult,
  TagAndXMTPAddress,
  TagResolveResult,
  TagRetiredResult,
} from "../../../../front-core/src/core/services/TagService"

export { normalizeTag, validateTag } from "../../../../front-core/src/utils/normalizeTag"

// Self-contained copy of front-core's `isZeroAddress` (validate.ts), inlined
// here rather than re-exported so the shim doesn't pull validate.ts's
// `@aztec/stdlib` AztecAddress import into the mobile test env. Keep in sync
// with packages/front-core/src/utils/validate.ts.
export function isZeroAddress(value: string | undefined | null): boolean {
  if (!value) return false
  const hex = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value
  return (hex.length === 40 || hex.length === 64) && /^0+$/.test(hex)
}

export { DepositStorage } from "../../../../front-core/src/core/services/deposits/DepositStorage"
export type {
  DepositPhase,
  DepositRecord,
} from "../../../../front-core/src/core/services/deposits/DepositStorage"

export { DepositTrackingService } from "../../../../front-core/src/core/services/deposits/DepositTrackingService"
export type {
  DepositFundingWalletContact,
  DepositTrackingServiceOptions,
  TrackOptions,
} from "../../../../front-core/src/core/services/deposits/DepositTrackingService"

export { registerAwaitingFundsDeposit } from "../../../../front-core/src/core/services/deposits/registerDeposit"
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
export type { RecordStorageOptions } from "../../../../front-core/src/core/services/bridge/RecordStorage"

export { PendingReceiveHintStore } from "../../../../front-core/src/core/services/transactions/PendingReceiveHintStore"
export { PendingReceiveHintPoller } from "../../../../front-core/src/core/services/transactions/PendingReceiveHintPoller"
export { OutgoingBroadcastQueue } from "../../../../front-core/src/core/services/xmtp/OutgoingBroadcastQueue"
export type {
  NodeLike as PendingHintNodeLike,
  TxReceiptLike as PendingHintTxReceiptLike,
} from "../../../../front-core/src/core/services/transactions/nodeLike"
export type {
  PendingReceiveHintRecord,
  PendingHintDiscardReason,
  UpsertHintInput,
  UpsertHintResult,
} from "../../../../front-core/src/core/services/transactions/types"

export { TransferBroadcaster } from "../../../../front-core/src/xmtp/TransferBroadcaster"
export type { BroadcastInput, BroadcastStatus } from "../../../../front-core/src/xmtp/types"

export { WITHDRAWAL_TERMINAL_PHASES } from "../../../../front-core/src/core/services/bridge/types"
export type {
  WithdrawalPhase,
  WithdrawalProvenance,
  WithdrawalRecord,
} from "../../../../front-core/src/core/services/bridge/types"

export { WithdrawalStorage } from "../../../../front-core/src/core/services/bridge/WithdrawalStorage"
export { WithdrawalTrackingService } from "../../../../front-core/src/core/services/bridge/WithdrawalTrackingService"
export type { WithdrawalTrackingServiceOptions } from "../../../../front-core/src/core/services/bridge/WithdrawalTrackingService"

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
export type { IZkJwtRegistryCheck } from "../../../../front-core/src/core/services/zkJwt/IZkJwtRegistryCheck"
export type {
  CachedZkProof,
  ZkJwtCallbacks,
  ZkJwtProgress,
  ZkJwtServiceDeps,
} from "../../../../front-core/src/core/services/zkJwt/ZkJwtService"

export type {
  Account,
  AccountState,
  SignKeyConfig,
  WebAuthnData,
} from "../../../../front-core/src/types/account"
export type {
  AddressKind,
  Contact,
  ContactAvatar,
  ContactIdentity,
  ContactL1Wallet,
  L1WalletContactProvenance,
} from "../../../../front-core/src/core/storages/ContactStorage"
export type { Token, Asset } from "../../../../front-core/src/types/tokens"

export class ZkJwtService {
  constructor() {
    unsupportedFrontCoreExport("ZkJwtService")
  }
}

export const AccountStorage = {
  get: () => unsupportedFrontCoreExport("AccountStorage"),
}

export class TestAlphaAuthService {
  constructor() {
    unsupportedFrontCoreExport("TestAlphaAuthService")
  }
}

export class TxLifecycleService {
  static get(): never {
    return unsupportedFrontCoreExport("TxLifecycleService")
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

export function useOidcKeyRegistryContext(): never {
  return unsupportedFrontCoreExport("useOidcKeyRegistryContext")
}
