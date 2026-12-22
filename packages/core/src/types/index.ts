import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { FieldLike } from "@aztec-labs/aztec.js/abi"
import type { TxSendResultImmediate } from "@aztec-labs/aztec.js/contracts"
import type { DEFAULT_CONTRACTS_NAME, SWAP_ON_WITHDRAW_OUTPUTS } from "../constants/index.js"

export { Network } from "../constants/index.js"
import type { Network } from "../constants/index.js"

export type NetworkType = Network

export type NetworkMap<T> = Record<Network, Record<string, T>>

export type SwapOnWithdrawOutput = (typeof SWAP_ON_WITHDRAW_OUTPUTS)[number]

export type SwapEscrowOutput = "DAI" | SwapOnWithdrawOutput

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]

export interface FetchResponse {
  readonly ok: boolean
  readonly status: number
  json(): Promise<unknown>
}

export interface FetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
  cache?: "no-cache"
}

export type FetchFunction = (input: string, init?: FetchInit) => Promise<FetchResponse>

export interface ContractServiceOptions {
  fetchFunction?: FetchFunction
  source: "profile" | "local-ledger"
  config?: ContractServiceConfig
  oxideEnvProfile?: OxideEnvProfile | null
  oxideTuple?: () => Promise<OxideEnvTuple>
  resolveClassArtifact?: (classId: string) => Promise<ContractArtifact>
  listClassIds?: (artifactName: string) => Promise<string[]>
  onL1AddressesLoaded?: (addresses: { token: string; portal: string }) => void
}

export interface OxideEnvProfile {
  manifestUrl: string
  portal: string
  expectedGitSha?: string
}

export interface ChainIdentity {
  l1ChainId: number
  rollupVersion: string
  rollupAddress: string
  inboxAddress: string
}

export interface ContractServiceConfigEntry {
  address?: string
  classId: string
  meta?: Record<string, unknown>
}

export interface ContractServiceConfig {
  network: Network
  configVersion: string
  contracts: Partial<Record<ContractName, ContractServiceConfigEntry>>
  oxide: OxideEnvProfile | null
}

export interface OxideFeature {
  id: string
  project: string
  bridges: Readonly<Record<string, string>>
  contracts: Readonly<Record<string, string>>
  variables: Readonly<Record<string, string | number | boolean>>
}

export interface OxideTokenImmutablesData {
  portal: string
  teeRegistry: string
  name: string
  symbol: string
  decimals: number
  maxNoteAmount: string
}

export interface OxideEnvTuple {
  version: string
  gitSha: string
  timestamp: string
  deployedAt: string
  deployedAtBlock?: string
  portal: string
  chainId?: string
  token: string
  underlying?: string
  bridgeKey?: string
  bridgeId?: string
  l2Token: string
  l2TokenImmutables?: Readonly<OxideTokenImmutablesData>
  enclaveUrl: string
  pcr0: string
  rollupVersion: string
  certManager?: string
  nitroValidator?: string
  registry?: string
  accountMetadataRegistry?: string
  accountFactory?: string
  paymaster?: string
  entryPoint?: string
  ensDomain?: string
  sipaFactory?: string
  depositSIPAFactory?: string
  registrationSIPAFactory?: string
  addPasskeySIPAFactory?: string
  sipaRecoveryProtocol?: "legacy-eoa" | "account"
  sipaResolver?: string
  registrationController?: string
  namePortal?: string
  resolverProofVerifier?: string
  resolverGatewayUrl?: string
  resolverOperator?: string
  depositSIPAImplementation?: string
  registrationSIPAImplementation?: string
  addPasskeySIPAImplementation?: string
  forwardingTable?: string
  feeToken?: string
  depositSubsidy?: string
  withdrawalSubsidy?: string
  proverSubsidy?: string
  plainWithdrawalExecutor?: string
  stablecoinWithdrawalExecutor?: string
  stablecoinWithdrawalSubsidy?: string
  l2Broadcaster?: string
  frozenNotesRefundVerifier?: string
  frozenDepositRefundVerifier?: string
  unprocessedDepositRefundVerifier?: string
  frozenNotesRefundVkSha256?: string
  frozenDepositRefundVkSha256?: string
  swapEscrowFactoryV2?: string
  skyEscrowFactory?: string
  acrossBridgeEscrowFactory?: string
  cctpBridgeEscrowFactory?: string
  features?: readonly OxideFeature[]
  operationExecutor?: string
  fpcFunder?: string
  fpcBeneficiary?: string
  fpcBeneficiarySalt?: string
  feeJar?: string
  priorSipaGenerations?: readonly SipaGeneration[]
}

export interface SipaGeneration {
  sipaFactory?: string
  depositSIPAFactory?: string
  registrationSIPAFactory?: string
  addPasskeySIPAFactory?: string
  forwardingTable?: string
  depositSIPAImplementation?: string
  registrationSIPAImplementation?: string
  addPasskeySIPAImplementation?: string
  depositSubsidy?: string
}

export interface IContractServiceStorage {
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>>
  setArtifactCache(contract: ContractName, artifactPromise: Promise<ContractArtifact>): void
}

export interface ILocalLedgerStorage extends IContractServiceStorage {
  getContractAddressMap(): Promise<Map<ContractName, AztecAddress>>
  getContractAddress(name: ContractName): Promise<AztecAddress | null>
  setContractAddress(name: ContractName, address: AztecAddress): Promise<void>
}

export { AUTH_TYPE } from "../constants/index.js"

export type PrfSlot = "first" | "second"

export type BackupKeyCreation = {
  created: {
    credentialId: string
    pubkey: Uint8Array
    aaguid?: string
    transports: readonly string[] | undefined
    userHandle: Uint8Array
    backupEligible?: boolean
  }
  slot: PrfSlot
  prfOutput: Uint8Array
  securityKey: boolean
  nonDiscoverable?: true
}

export type SignInRoute = "this-device" | "phone" | "security-key"

export type PasskeyReach = string

export type PasskeyCreation = object

export type PasskeyChoice = string

export type PasskeyReopen = string

export interface PasskeyTypes {
  reach: PasskeyReach
  creation: PasskeyCreation
  choice: PasskeyChoice
  reopen: PasskeyReopen
}

export {
  TokenActionEnum,
  PaylinkActionEnum,
  QueueStatus,
  TransactionProgress,
} from "../constants/index.js"

export type BaseTransactionResult = {
  txHash: string
  revertReason?: {
    functionErrorStack?: {
      functionSelector?: string
    }[]
  }
}

export type SentTransaction = {
  txHash: string
} & Omit<TxSendResultImmediate, "txHash"> &
  Record<string, unknown>

export type PayToEmailSendResult = BaseTransactionResult & {
  email: string | null
}

export type PayToEmailCreateResult = BaseTransactionResult & {
  payToEmailSecret: string
  senderAddress: string
  partialAddress: string
  email: string
}

export type PayToEmailRefundResult = BaseTransactionResult

export type PayToEmailSendTransactionResult = {
  txPromise: Promise<PayToEmailSendResult>
  txHash: Promise<string>
}

export type PayToEmailCreateTransactionResult = {
  txPromise: Promise<PayToEmailCreateResult>
  txHash: Promise<string>
  payToEmailSecret: string
  senderAddress: string
  partialAddress: string
  email: string
  tokenAddress: string
  initHash: string
  classID: string
  ciphertext: Fr[]
}

export type PayToEmailRefundTransactionResult = {
  txPromise: Promise<PayToEmailRefundResult>
  txHash: Promise<string>
}

export type TokenTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
  sentTx: Promise<SentTransaction>
}

export type AutoShieldTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export type AccountTransactionResult = {
  txPromise: Promise<BaseTransactionResult>
  txHash: Promise<string>
}

export interface PendingTxRecord {
  readonly txHash: string
  readonly expiresAtMs: number
  readonly submittedAt: number
}

export interface EmailCommitmentInput {
  email: string
}

export type CommitmentInput = string | EmailCommitmentInput

export type PayLinkAsset = {
  name: string
  symbol: string
  address: string
  decimals: number
  balance?: number
  publicBalance?: number
  privateBalance?: number
  price?: number
  change?: number
  changeAmount?: number
  logo?: string
}

export interface BaseClaimInput {
  [key: string]: unknown
}

export interface DirectClaimInput extends BaseClaimInput {}

export interface PaylinkWindow {
  fromClaimable: bigint
  untilClaimable: bigint
  refundableUntil: bigint
}

export interface ZkProofClaimInput {
  zkProof: {
    vkey: FieldLike[]
    proof: FieldLike[]
    public_inputs: string[]
  }
}

export type {
  RegistrationIntent,
  UserRecord,
  K1PointArg,
  RegistrationKind,
  RegistrationSchedule,
  RegistrationPricing,
  SignedTermsResponse,
  NameHold,
  NameClaimResponse,
  DrawnNameResponse,
  NameReservationResponse,
} from "./registration.js"

export type { LocalConfig } from "../constants/index.js"

export { ProvingStage, type OriginalFlowKind, type TxKind } from "./proving.js"

export type {
  BenchmarkFlow,
  BenchmarkSampleStatus,
  PhaseDurations,
  SimFunctionTiming,
  BenchmarkSample,
} from "./benchmark.js"

export type WithdrawalPhase =
  | "submitting"
  | "l2_mined"
  | "awaiting_proven"
  | "finalizing_l1"
  | "swapping"
  | "bridging"
  | "recoverable"
  | "recovered"
  | "done"
  | "failed"

export type WithdrawalGroupLeg = "gas" | "funds"

export type SIPADepositPhase =
  | "resolved"
  | "funding"
  | "funded"
  | "broadcast"
  | "sweeping"
  | "pendingClaim"
  | "claimed"
  | "failed"
  | "recoverable"
  | "recovered"
export type {
  FrozenDepositDescriptor,
  FrozenMigrationFundingBatch,
  FrozenRefundKind,
  MigrationDirectDeposit,
  MigrationFundingBatch,
  MigrationSavedOperation,
} from "./metadataMigration.js"
export type {
  SourceSavingsMove,
  SourceAccountKeys,
  SourceArtifactManifest,
  SourceExecutorCall,
  SourceGenerationModule,
  SourceGenerationOpenParams,
  SourceGenerationSession,
  SourceL1Operation,
  SourcePasskey,
  SourcePaylinkRows,
  SourceRefundCandidates,
  SourceRefundRuntime,
  SourceSipaScan,
} from "./sourceGeneration.js"
export { SOURCE_GENERATION_PROTOCOL } from "./sourceGeneration.js"
