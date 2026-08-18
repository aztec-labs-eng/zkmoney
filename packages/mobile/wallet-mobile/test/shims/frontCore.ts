function unsupportedFrontCoreExport(name: string): never {
  throw new Error(
    `@obsidion/front-core test shim does not provide ${name}. ` +
      "Mock it in the test or move the test to a build-backed integration suite.",
  )
}

export type { IStorageAdapter } from "../../../../front-core/src/core/storages/adapter"

export { ContactStorage } from "../../../../front-core/src/core/storages/ContactStorage"
export {
  updateSavedL1WalletContact,
  upsertDepositL1WalletContact,
  upsertSavedL1WalletContact,
} from "../../../../front-core/src/core/storages/l1WalletContacts"
export type {
  UpdateSavedL1WalletContactParams,
  UpsertDepositL1WalletContactParams,
  UpsertSavedL1WalletContactParams,
} from "../../../../front-core/src/core/storages/l1WalletContacts"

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

// Shared payment-request feed projection (pure transforms).
export {
  buildPaidLinkRows,
  buildRequestRows,
  payerForPaidLink,
  withoutPaidLinkReceives,
} from "../../../../front-core/src/utils/requestRows"
export { requestLinkedSipaAddresses } from "../../../../front-core/src/core/paymentRequest/sipaRequestFulfillment"
export type {
  RequestRowView,
  PaidLinkPayer,
  PaidLinkSipaDeposit,
} from "../../../../front-core/src/utils/requestRows"
export type { RequestInlinePacket } from "../../../../front-core/src/core/paymentRequest/requestInlineCodec"
export {
  buildRequestShareUrl,
  formatExpiryDuration,
  mintRequestLink,
  RequestLinkMintError,
} from "../../../../front-core/src/core/paymentRequest/requestLinkMint"
export type {
  MintedRequestLink,
  MintRequestLinkArgs,
} from "../../../../front-core/src/core/paymentRequest/requestLinkMint"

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
export {
  PAYLINK_STATUS_LABEL,
  paylinkStatusFor,
} from "../../../../front-core/src/core/services/paylink/paylinkStatus"
export type { PaylinkStatusKind } from "../../../../front-core/src/core/services/paylink/paylinkStatus"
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
  ReceiveInput,
  ReceiveStatus,
  RejectReason,
  TransactionStoreWrites,
  TransferEventClaimsEnvelope,
  VerifiedTransferEvent,
} from "../../../../front-core/src/xmtp/receiverTypes"

export { TransferReceiver } from "../../../../front-core/src/xmtp/TransferReceiver"

export { normalizeTag, validateTag } from "../../../../front-core/src/utils/normalizeTag"

// Pure escrow-amount parse (comma-normalize → parseUnits); no runtime deps.
export { parseEscrowAmount } from "../../../../front-core/src/utils/escrowAmount"

// Self-contained copy of front-core's `isZeroAddress` (validate.ts), inlined
// here rather than re-exported so the shim doesn't pull validate.ts's
// `@aztec/stdlib` AztecAddress import into the mobile test env. Keep in sync
// with packages/front-core/src/utils/validate.ts.
export function isZeroAddress(value: string | undefined | null): boolean {
  if (!value) return false
  const hex = value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value
  return (hex.length === 40 || hex.length === 64) && /^0+$/.test(hex)
}

export {
  composeWireNameHash,
  matchWireNameHash,
} from "../../../../front-core/src/core/services/wireDomain"

// Generation store naming (pure — no node-client import).
export {
  generationStorePrefix,
  legacyStoreBaseName,
  prePrefixLineageVersion,
} from "../../../../front-core/src/core/migration/storeNames"

// Migration generation-stack seam (pure TS — type-only @aztec imports, no runtime).
// v4GenerationStack + generationStackFactory + migrationFlow are dependency-free, so
// the mobile escape-proof-creation tests exercise the real register/get/adapt path.
export { makeV4GenerationStack } from "../../../../front-core/src/core/migration/v4GenerationStack"
export type { V4StackDeps } from "../../../../front-core/src/core/migration/v4GenerationStack"
export {
  registerGenerationStack,
  getGenerationStack,
  clearGenerationStacks,
  withFailClosedValidation,
} from "../../../../front-core/src/core/migration/generationStackFactory"
export {
  advanceMigration,
  newMigrationRecord,
  retryMigrationRecord,
  unitsAwaitingExecution,
  withExitOperation,
  MIGRATION_TERMINAL_PHASES,
  MAX_DEPOSIT_ATTEMPTS,
  MigrationStepError,
} from "../../../../front-core/src/core/migration/migrationFlow"
export type {
  BroadcastEntryRef,
  ExitOperationEntry,
  ExitOperations,
  ExitOperationState,
  MigrationPhase,
  MigrationRecord,
  MigrationResidual,
  MigrationSteps,
  PersistMigration,
  SubmitWithdrawalResult,
} from "../../../../front-core/src/core/migration/migrationFlow"
export { ExitBundleCodecError } from "../../../../front-core/src/core/migration/exitBundleCodec"

export { SIPADepositStore } from "../../../../front-core/src/core/services/deposits/SIPADepositStore"
export type {
  SIPADepositPhase,
  SIPADepositRecord,
} from "../../../../front-core/src/core/services/deposits/SIPADepositStore"

export { depositAmounts } from "../../../../front-core/src/core/services/deposits/depositAmounts"
export type { DepositAmounts } from "../../../../front-core/src/core/services/deposits/depositAmounts"

// Withdrawal step ladder (pure table + index derivation).
export {
  WITHDRAWAL_STEPS,
  withdrawalStepIndex,
} from "../../../../front-core/src/core/services/bridge/withdrawalSteps"
export type { WithdrawalStep } from "../../../../front-core/src/core/services/bridge/withdrawalSteps"

// Shared string/url helpers (pure).
export { truncateMiddle } from "../../../../front-core/src/utils/shortenAddr"
export { l2ExplorerTxEffectsBase } from "../../../../front-core/src/utils/explorer"

// Shared counterparty→contact resolution (pure, no runtime deps).
export {
  resolveContactByCounterparty,
  resolveContactForTx,
} from "../../../../front-core/src/core/txContactResolution"
export type { TxContactDirectory } from "../../../../front-core/src/core/txContactResolution"

// Shared contact-chat assembly (pure presenter, no runtime deps).
export {
  buildChatMessages,
  buildContactPayload,
  formatDateLabel,
  formatTimeLabel,
} from "../../../../front-core/src/core/paymentsChat"
export type {
  BuildChatMessageSources,
  ChatMessage,
  ChatMessageRole,
  ContactChatPayload,
  PaylinkChatItem,
  SelectedContact,
} from "../../../../front-core/src/core/paymentsChat"

// Payment-request store + type family + storage key (mobile delegates to the class over AsyncStorage).
export { REQUEST_STORAGE_KEY } from "../../../../front-core/src/core/storages/storage-constants"
export { RequestStorage } from "../../../../front-core/src/core/storages/RequestStorage"
export type {
  PaymentRequest,
  RequestDirection,
  RequestKind,
  RequestStatus,
} from "../../../../front-core/src/core/storages/RequestStorage"

export {
  RegistryTagResolver,
  TagValidationError,
} from "../../../../front-core/src/core/services/RegistryTagResolver"
export type {
  RegistryTagResolution,
  RegistryTagResolverConfig,
} from "../../../../front-core/src/core/services/RegistryTagResolver"

// Oxide onboarding + SIPA + tag resolution, lifted into front-core/src/oxide.
// Re-exported so mobile's platform shims, hooks, and their tests resolve the
// single front-core source through this vitest alias.
export {
  AccountServiceClient,
  AccountServiceError,
  ATTEST_KEY_PREIMAGE,
} from "../../../../front-core/src/oxide/accountServiceClient"
export type {
  AssertionProvider,
  SponsorResponse,
  UserOpReceipt,
} from "../../../../front-core/src/oxide/accountServiceClient"

export {
  deriveBootstrapKey,
  deriveStealthKey,
} from "../../../../front-core/src/oxide/oxideAccountKeys"

export {
  createOxideL1Reader,
  fetchSignupResolver,
  oxideEnvFromTuple,
  resolveOxideAccountFactory,
  resolveStoredR1Key,
} from "../../../../front-core/src/oxide/oxideRegistrationDeps"

export {
  adoptSponsorship,
  packedToJson,
  resumeOxideRegistration,
  startOxideRegistrationSession,
  waitForUserOpReceipt,
} from "../../../../front-core/src/oxide/oxideRegistration"
export type {
  OxideAccountServiceRoutes,
  OxideL1Reader,
  OxideOptimisticSessionDeps,
  OxideRegistrationEnv,
  OxideResumeDeps,
  OxideResumeOutcome,
  OxideSessionResult,
  OxideSignDeps,
  ResumeOptions,
} from "../../../../front-core/src/oxide/oxideRegistration"

export { pubkeyToR1KeyArg, toWebAuthnAuthArg } from "../../../../front-core/src/oxide/oxideWebAuthn"

export { setupSipaDiscovery } from "../../../../front-core/src/oxide/sipaDiscovery"
export { syncSipaDeposits } from "../../../../front-core/src/oxide/sipaClaims"
export { runSipaRecovery } from "../../../../front-core/src/oxide/sipaRecovery"

export { loadOxideManifestTuple } from "../../../../front-core/src/oxide/loadOxideManifestTuple"

export {
  isTagRegisteredOnRegistry,
  resolveTagViaRegistry,
} from "../../../../front-core/src/oxide/registryTagResolution"

// Optimistic-onboarding pending record: the badge hooks, pending copy, and resume mount all
// drive the real store over an in-memory adapter.
export {
  ESCALATION_MAX_AGE_MS,
  ESCALATION_MAX_RETRIES,
  PendingRegistrationStore,
  isRegistrationEscalated,
  isTerminalRegistrationPhase,
  registrationUiState,
} from "../../../../front-core/src/core/services/registration"
export type {
  PendingRegistrationPhase,
  PendingRegistrationRecord,
  RegistrationUiState,
} from "../../../../front-core/src/core/services/registration"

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

export function resolveAssetConstants() {
  return {
    DAI: { name: "DAI", symbol: "DAI", decimals: 18 },
    ANY: { name: "Unknown", symbol: "??", decimals: 18 },
  }
}

// Token identity — mirrors packages/front-core/src/utils/tokenIdentity.ts. Real
// implementations rather than throwing stubs, because the notification and
// paylink paths under test run their output through these.
const WALLET_TOKEN_SYMBOL = "DAI"
const LEGACY_WALLET_TOKEN_SYMBOLS = ["BOLD", "USDC"]

export function isWalletTokenSymbol(symbol: string | undefined | null): boolean {
  if (!symbol) return false
  const upper = symbol.toUpperCase()
  return (
    upper === WALLET_TOKEN_SYMBOL ||
    LEGACY_WALLET_TOKEN_SYMBOLS.some((alias) => alias.toUpperCase() === upper)
  )
}

export function selectWalletAsset<T extends { symbol: string; address: string }>(
  assets: T[] | null | undefined,
  activeAddress: string | null | undefined,
): T | null {
  if (!assets?.length) return null
  const candidates = assets.filter((a) => isWalletTokenSymbol(a.symbol))
  if (candidates.length === 0) return null
  if (activeAddress) {
    const target = activeAddress.toLowerCase()
    return candidates.find((a) => a.address.toLowerCase() === target) ?? null
  }
  return candidates.length === 1 ? candidates[0]! : null
}

export function canonicalTokenSymbol<T extends string | undefined | null>(
  symbol: T,
  row?: { name?: string },
): T {
  if (!symbol) return symbol
  if (isWalletTokenSymbol(symbol)) return WALLET_TOKEN_SYMBOL as T
  const name = row?.name?.toLowerCase()
  if (name && (name.includes("usdc") || name.includes("usd coin"))) {
    return WALLET_TOKEN_SYMBOL as T
  }
  return symbol
}

export function canonicalizeTokenSymbolsInText(text: string): string {
  if (!text) return text
  return LEGACY_WALLET_TOKEN_SYMBOLS.reduce(
    (out, alias) => out.replace(new RegExp(`\\b${alias}\\b`, "g"), WALLET_TOKEN_SYMBOL),
    text,
  )
}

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
