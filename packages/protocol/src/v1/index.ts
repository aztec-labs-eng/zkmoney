/**
 * zk.money protocol interface, version 1 (draft).
 *
 * The contract every zk.money wallet (web, mobile, CLI) programs against. These types fix its
 * shape; docs/protocol/v1.md specifies the behavior behind each member, and that behavior is part
 * of the contract.
 */

declare const brand: unique symbol

/** A `T` that only a parser or the protocol produces. */
export type Brand<T, Name extends string> = T & { readonly [brand]: Name }

/** Lowercase hex with a `0x` prefix. */
export type Hex = `0x${string}`

/** Unix time in milliseconds. Deadlines are measured against chain time. */
export type Timestamp = number

/** Names a network, such as `mainnet` or `testnet`. */
export type NetworkId = string
/** Names one asset on every deployment of a network, such as `dai`. */
export type AssetId = Brand<string, "AssetId">
export type OperationId = Brand<string, "OperationId">

/** The 32-byte secret every key of an account derives from. It never leaves the device. */
export type MasterSecret = Brand<Hex, "MasterSecret">

/** A normalized bare tag, such as `alice`. */
export type Tag = Brand<string, "Tag">
/** ENS namehash of `<tag>.<nameDomain>`. The chain holds a tag only in this form. */
export type NameHash = Brand<Hex, "NameHash">

/** An address on Ethereum or another EVM chain the network reaches. */
export type EvmAddress = Brand<Hex, "EvmAddress">
export type AztecAddress = Brand<Hex, "AztecAddress">
export type TxHash = Brand<Hex, "TxHash">

/** WebAuthn credential id, base64url. */
export type CredentialId = string
/** A payment link. Whoever holds it can claim its funds. */
export type PaylinkUrl = Brand<string, "PaylinkUrl">

/** An EVM chain the network reaches. `network.chains` lists them. */
export type ChainName = "ethereum" | "base" | (string & {})
/** Where funds are: in zk.money, or on an EVM chain. */
export type Location = "zkMoney" | ChainName

/** A quantity of one zk.money asset in its smallest unit. */
export interface Amount {
  readonly asset: AssetId
  readonly value: bigint
}

/** A quantity of a token on an EVM chain in its smallest unit. */
export interface TokenAmount {
  readonly token: Token
  readonly value: bigint
}

// Network

export interface NetworkInfo {
  readonly id: NetworkId
  /** The Aztec rollup the network runs on now. v1 behavior does not depend on it. */
  readonly rollupVersion: bigint
  /** Parent domain of every tag: tag `alice` is the name `alice.<nameDomain>`. */
  readonly nameDomain: string
  /** WebAuthn relying party every passkey of this network is created under. */
  readonly passkeyRpId: string
  /** Ethereum first. */
  readonly chains: readonly ChainInfo[]
  readonly assets: readonly AssetInfo[]
  readonly limits: NetworkLimits
  readonly features: NetworkFeatures
}

export interface ChainInfo {
  readonly name: ChainName
  readonly chainId: number
  /** Deposit addresses can be opened on this chain. */
  readonly deposits: boolean
  /** Withdrawals and paylink claims can pay out on this chain. */
  readonly payouts: boolean
}

export interface AssetInfo {
  readonly id: AssetId
  readonly symbol: string
  readonly decimals: number
  /** The most one transaction can move. An action may set a lower limit; its quote reports it. */
  readonly maxAmount: bigint
}

export interface NetworkLimits {
  /** UTF-8 bytes a payment memo can carry. */
  readonly paymentMemoBytes: number
  /** UTF-8 bytes a paylink memo can carry. */
  readonly paylinkMemoBytes: number
}

export interface NetworkFeatures {
  /** Paylinks only the owner of an email address can claim. */
  readonly emailPaylinks: boolean
  /** Registration paid from a paylink. */
  readonly paylinkRegistration: boolean
}

export interface Token {
  readonly chain: ChainName
  readonly address: EvmAddress
  readonly symbol: string
  readonly decimals: number
}

/** A token a deposit or funding address accepts, in that token's units. */
export interface AcceptedToken {
  readonly token: Token
  /** The least amount that completes the action. */
  readonly minimum: bigint
  /** The amount to ask the user for. It covers conversion slippage. */
  readonly suggested: bigint
}

/** A transaction for the user to submit from any account on its chain. */
export interface EvmTransaction {
  readonly chainId: number
  readonly to: EvmAddress
  readonly data: Hex
  readonly value: bigint
}

// Signing and storage

export interface P256PublicKey {
  /** 32 bytes. */
  readonly x: Hex
  /** 32 bytes. */
  readonly y: Hex
}

export interface Passkey {
  readonly credentialId: CredentialId
  readonly publicKey: P256PublicKey
}

/** PRF extension outputs, 32 bytes each, for the two salts in `Keys.prfSalts`. */
export interface PrfOutputs {
  readonly first?: Uint8Array
  readonly second?: Uint8Array
}

/**
 * Signs with one of the account's passkeys. WebAuthn in a browser, the OS passkey API on a phone
 * and a software P-256 key in a test all return the same WebAuthn assertion.
 */
export interface Signer {
  /** Rejects with a `cancelled` ProtocolError when the user declines. */
  sign(request: SignRequest): Promise<PasskeySignature>
}

export interface SignRequest {
  /** The WebAuthn challenge, 32 bytes. */
  readonly challenge: Uint8Array
  /** The passkeys that may sign. Empty lets the user pick any passkey under `passkeyRpId`. */
  readonly credentialIds: readonly CredentialId[]
  /** Salts to evaluate the PRF extension on. The signature then carries the outputs. */
  readonly prf?: { readonly first: Uint8Array; readonly second: Uint8Array }
  /** What the user approves, to word the prompt. An unknown value gets a generic prompt. */
  readonly purpose: OperationKind | (string & {})
}

export interface PasskeySignature {
  readonly credentialId: CredentialId
  readonly authenticatorData: Uint8Array
  readonly clientDataJSON: Uint8Array
  /** DER-encoded ECDSA P-256 signature, as WebAuthn returns it. */
  readonly signature: Uint8Array
  readonly userHandle?: Uint8Array
  /** The PRF outputs, when the request named salts. */
  readonly prf?: PrfOutputs
}

/** Durable key-value storage from the platform. Account data in it is encrypted. */
export interface ProtocolStorage {
  get(key: string): Promise<Uint8Array | undefined>
  keys(prefix: string): Promise<readonly string[]>
  /** Applies every entry atomically and resolves once durable. `undefined` deletes the key. */
  write(entries: readonly (readonly [key: string, value: Uint8Array | undefined])[]): Promise<void>
}

// Entry point

export interface ProtocolOptions {
  readonly network: NetworkId
  readonly storage: ProtocolStorage
  /** Endpoints the user chose. The protocol trusts them as it trusts its defaults. */
  readonly endpoints?: {
    readonly aztecNode?: string
    /** RPC URL by chain name. */
    readonly rpc?: Readonly<Record<string, string>>
  }
}

/** The one export an implementation of v1 provides. */
export type CreateZkMoneyProtocolV1 = (options: ProtocolOptions) => Promise<ZkMoneyProtocolV1>

export interface ZkMoneyProtocolV1 {
  readonly interfaceVersion: 1
  /** For diagnostics. Behavior never depends on it. */
  readonly implementation: { readonly name: string; readonly version: string }
  readonly network: NetworkInfo
  readonly parse: Parsers
  readonly keys: Keys
  readonly names: Names

  quoteRegistration(input: RegistrationRequest): Promise<RegistrationQuote>
  /** Creates an account for a new passkey and registers its tag. */
  registerAccount(
    input: RegisterAccountInput,
    options?: ActionOptions<"registration">,
  ): Promise<RegisteredAccount>
  /** Finds the account a passkey controls, on a device that holds nothing for it. */
  recoverAccount(signer: Signer, input?: RecoverAccountInput): Promise<RecoveryResult>
  /** Opens an account from a secret the platform kept. */
  openAccount(input: OpenAccountInput): Promise<Account>

  /** Reads a link without spending it. */
  inspectPaylink(link: PaylinkUrl): Promise<PaylinkInfo>
  quoteCashOutPaylink(input: PaylinkCashOutInput): Promise<PaylinkClaimQuote>
  /** Pays a link out to an EVM address with no account. Needs a link made with `sponsorClaim`. */
  cashOutPaylink(
    input: PaylinkCashOutInput,
    options?: ActionOptions<"paylinkClaim">,
  ): Promise<Operation<"paylinkClaim">>
  /** Operations this device started with no account. */
  readonly operations: Operations

  isProtocolError(error: unknown): error is ProtocolError
}

/** A passkey the platform just created under `network.passkeyRpId`. */
export interface NewPasskey {
  readonly passkey: Passkey
  /** Evaluated on `keys.prfSalts` at creation. */
  readonly prf: PrfOutputs
  /** Selects which PRF output the secret comes from, or seals it for a backup passkey. */
  readonly attachment: "platform" | "crossPlatform"
}

export interface RegistrationRequest {
  readonly tag: Tag
  /** Default `{ kind: "transfer", chain: "ethereum" }`. */
  readonly funding?: RegistrationFunding
}

export type RegistrationFunding =
  /** The user sends tokens to a funding address on `chain`. */
  | { readonly kind: "transfer"; readonly chain: ChainName }
  /** `idToken` proves the email of an email-locked link. Used on the device; never sent. */
  | { readonly kind: "paylink"; readonly link: PaylinkUrl; readonly idToken?: string }

export interface RegisterAccountInput extends NewPasskey, RegistrationRequest {}

export interface RecoverAccountInput {
  /** The tag the user says they hold. A backup passkey needs it to find its account. */
  readonly tag?: Tag
}

export interface OpenAccountInput {
  readonly secret: MasterSecret
  readonly passkeys: readonly Passkey[]
}

/** The platform keeps `secret` in its secure storage to open the account later. */
export interface AccountAccess {
  readonly account: Account
  readonly secret: MasterSecret
}

export interface RegisteredAccount extends AccountAccess {
  readonly registration: Operation<"registration">
}

export type RecoveryResult =
  | ({ readonly status: "found" } & AccountAccess)
  /** No account exists for this passkey, so registering one is safe. */
  | { readonly status: "notFound" }

// Keys and names

/** Checks untrusted input. Each returns null for input that can never be valid on this network. */
export interface Parsers {
  /** Accepts `alice`, `@alice`, `alice.<nameDomain>` and `alice.zk.money`. */
  tag(input: string): Tag | null
  evmAddress(input: string): EvmAddress | null
  aztecAddress(input: string): AztecAddress | null
  /** Accepts every link form a v1 implementation has produced. */
  paylink(input: string): PaylinkUrl | null
  masterSecret(input: string): MasterSecret | null
}

export interface Keys {
  /** The salts to evaluate the PRF extension with, at creation and at every sign-in. */
  readonly prfSalts: { readonly first: Uint8Array; readonly second: Uint8Array }
  /** The secret one 32-byte PRF output yields. */
  masterSecretFromPrf(output: Uint8Array): MasterSecret
  /** The public addresses the secret determines on this network. */
  deriveIdentity(secret: MasterSecret): DerivedIdentity
  /** The Aztec address of the account that a secret and its passkey set control on this network. */
  deriveAztecAddress(
    secret: MasterSecret,
    passkeys: readonly P256PublicKey[],
  ): Promise<AztecAddress>
}

export interface DerivedIdentity {
  /** Identifies the account to messaging and signs for it before its first passkey is installed. */
  readonly messagingAddress: EvmAddress
  /** The Ethereum account this network creates for the secret. `Account.l1Address` is final. */
  readonly l1Account: EvmAddress
}

export interface Names {
  nameHash(tag: Tag): NameHash
  availability(tag: Tag): Promise<TagAvailability>
  /** Who holds a tag, and the address that pays them. */
  lookup(tag: Tag): Promise<TagLookup>
  /** The name an Ethereum account holds, as its hash. */
  nameOf(account: EvmAddress): Promise<NameHash | null>
}

/** `reserved`: another account is registering it. */
export type TagAvailability = "available" | "registered" | "reserved" | "blocked"

export type TagLookup =
  | { readonly status: "registered"; readonly record: AccountRecord }
  | { readonly status: "unregistered" }
  /** Registered on a rollup the network has left. It cannot receive until it migrates. */
  | { readonly status: "notUpgraded"; readonly l1Account: EvmAddress }

export interface AccountRecord {
  readonly tag: Tag
  readonly nameHash: NameHash
  readonly l1Account: EvmAddress
  readonly aztecAddress: AztecAddress
  readonly messagingAddress: EvmAddress
}

// Accounts

export interface Account {
  /** The Ethereum account that holds the tag. */
  readonly l1Address: EvmAddress
  readonly aztecAddress: AztecAddress
  readonly messagingAddress: EvmAddress
  readonly passkeys: readonly Passkey[]

  status(): Promise<AccountStatus>
  balances(): Promise<readonly Balance[]>
  /** Funds this account received, newest first. */
  received(query?: PageQuery): Promise<Page<ReceivedPayment>>
  /** Links this account created, newest first. */
  paylinks(query?: PageQuery): Promise<Page<CreatedPaylink>>
  readonly operations: Operations
  readonly quotes: Quotes

  /** Gives a registration that has not received its funds another tag. */
  changeTag(input: { readonly tag: Tag }): Promise<Operation<"registration">>
  /** Adds a backup passkey that can also control the account. */
  addBackupPasskey(
    input: AddPasskeyInput,
    signer: Signer,
    options?: ActionOptions<"addPasskey">,
  ): Promise<Operation<"addPasskey">>
  /** Opens a fresh address on `chain` whose deposits credit this account. */
  openDepositAddress(input: DepositInput): Promise<Operation<"deposit">>
  sendPayment(
    input: PaymentInput,
    signer: Signer,
    options?: ActionOptions<"payment">,
  ): Promise<Operation<"payment">>
  withdraw(
    input: WithdrawalInput,
    signer: Signer,
    options?: ActionOptions<"withdrawal">,
  ): Promise<Operation<"withdrawal">>
  createPaylink(
    input: PaylinkCreateInput,
    signer: Signer,
    options?: ActionOptions<"paylinkCreate">,
  ): Promise<Operation<"paylinkCreate">>
  claimPaylink(
    input: PaylinkClaimInput,
    signer: Signer,
    options?: ActionOptions<"paylinkClaim">,
  ): Promise<Operation<"paylinkClaim">>
  /** Takes back the funds of a link this account created. */
  refundPaylink(
    input: { readonly link: PaylinkUrl },
    signer: Signer,
    options?: ActionOptions<"paylinkRefund">,
  ): Promise<Operation<"paylinkRefund">>
  /** Moves the account and its funds from rollups the network has left to the current one. */
  migrate(signer: Signer, options?: ActionOptions<"migration">): Promise<Operation<"migration">>
  /** Moves funds that reached the account's earlier Aztec addresses to its current one. */
  collectFunds(
    signer: Signer,
    options?: ActionOptions<"collection">,
  ): Promise<Operation<"collection">>

  /** Drops the secret from memory. Every later call rejects. */
  close(): Promise<void>
}

/** Prices an action without signing or submitting anything. */
export interface Quotes {
  addBackupPasskey(input: AddPasskeyInput): Promise<AddPasskeyQuote>
  sendPayment(input: PaymentInput): Promise<PaymentQuote>
  withdraw(input: WithdrawalInput): Promise<WithdrawalQuote>
  createPaylink(input: PaylinkCreateInput): Promise<PaylinkCreateQuote>
  claimPaylink(input: PaylinkClaimInput): Promise<PaylinkClaimQuote>
  refundPaylink(input: { readonly link: PaylinkUrl }): Promise<PaylinkRefundQuote>
  migrate(): Promise<MigrationQuote>
  collectFunds(): Promise<CollectionQuote>
}

export interface ActionOptions<K extends ActionKind> {
  /** The quote the user reviewed. The action runs only while it still holds. */
  readonly quote?: Actions[K]["quote"]
  /** A later call with the same key returns this call's operation. */
  readonly key?: string
}

export type AccountStatus =
  | { readonly kind: "unregistered" }
  | { readonly kind: "registering"; readonly operation: OperationId }
  | { readonly kind: "registered"; readonly nameHash: NameHash; readonly tag: Tag | null }
  | { readonly kind: "migrationRequired"; readonly nameHash: NameHash; readonly tag: Tag | null }
  /** Another device changed the passkey set. Open the account again with `passkeys`. */
  | { readonly kind: "outdated"; readonly passkeys: readonly Passkey[] }

export interface Balance {
  readonly asset: AssetId
  /** Spendable now. */
  readonly available: bigint
  /** On its way to the account; it arrives without any action. */
  readonly incoming: bigint
}

export interface ReceivedPayment {
  readonly id: string
  readonly amount: Amount
  readonly source: PaymentSource
  readonly memo: string | null
  readonly requestId: Hex | null
  readonly receivedAt: Timestamp
  /** The chain can no longer reverse it. */
  readonly final: boolean
}

export type PaymentSource =
  /** `tag` is set only when it resolves to `aztecAddress`. */
  | { readonly kind: "account"; readonly aztecAddress: AztecAddress; readonly tag: Tag | null }
  | { readonly kind: "deposit"; readonly chain: ChainName; readonly token: EvmAddress }
  | { readonly kind: "paylink" }

export interface PageQuery {
  readonly cursor?: string
  readonly limit?: number
}

export interface Page<T> {
  readonly items: readonly T[]
  /** Cursor for the next page, or null at the end. */
  readonly next: string | null
}

// Action inputs

/** A zk.money account, by tag or by address. */
export type Recipient = { readonly tag: Tag } | { readonly aztecAddress: AztecAddress }

/** An address on an EVM chain the network pays out to. */
export interface EvmDestination {
  readonly chain: ChainName
  readonly address: EvmAddress
  /** The token that arrives. Default: the asset's own token on `chain`. */
  readonly token?: EvmAddress
}

/** The backup passkey. Its PRF output seals the secret. */
export type AddPasskeyInput = NewPasskey

export interface DepositInput {
  readonly asset: AssetId
  /** Default `ethereum`. */
  readonly chain?: ChainName
}

export interface PaymentInput {
  readonly to: Recipient
  readonly amount: Amount
  /** Readable by the recipient only. At most `network.limits.paymentMemoBytes`. */
  readonly memo?: string
  /** The payment request this payment answers. */
  readonly requestId?: Hex
  /** Tells the recipient this account's tag. Default true. */
  readonly revealTag?: boolean
}

export interface WithdrawalInput {
  readonly to: EvmDestination
  /** Leaves the account. */
  readonly amount: Amount
  /** Pays to release sooner, when the network offers it. */
  readonly fast?: boolean
}

export interface PaylinkCreateInput {
  readonly amount: Amount
  /** Default 30 days after creation, and at least one day after it. */
  readonly claimableUntil?: Timestamp
  /** At most `network.limits.paylinkMemoBytes`. */
  readonly memo?: string
  /** Default true. */
  readonly revealTag?: boolean
  /** Only the owner of this address can claim. Needs `network.features.emailPaylinks`. */
  readonly email?: string
  /** Lets a claimer with no account cash the link out (`cashOutPaylink`). */
  readonly sponsorClaim?: boolean
}

export interface PaylinkClaimInput {
  readonly link: PaylinkUrl
  /** Default: this account. */
  readonly to?: Recipient | EvmDestination
  /** OIDC ID token for the email of an email-locked link. Used on the device; never sent. */
  readonly idToken?: string
}

export interface PaylinkCashOutInput {
  readonly link: PaylinkUrl
  readonly to: EvmDestination
  /** OIDC ID token for the email of an email-locked link. Used on the device; never sent. */
  readonly idToken?: string
}

export interface CreatedPaylink {
  readonly link: PaylinkUrl
  readonly amount: Amount
  readonly status: PaylinkStatus
  readonly createdAt: Timestamp
  readonly claimableUntil: Timestamp
}

export interface PaylinkInfo {
  readonly status: PaylinkStatus
  /** Null until the link's funds are on chain. */
  readonly amount: Amount | null
  readonly claimableFrom: Timestamp
  readonly claimableUntil: Timestamp
  readonly emailLocked: boolean
  /** `cashOutPaylink` can pay it out with no account. */
  readonly sponsored: boolean
  readonly memo: string | null
  readonly senderTag: Tag | null
}

/**
 * `pending`: not claimable yet. `spent`: claimed or refunded. `retired`: made on a rollup the
 * network has left; only its creator can recover the funds.
 */
export type PaylinkStatus = "pending" | "claimable" | "spent" | "expired" | "retired"

// Quotes, details and results

export type Fee =
  | { readonly kind: "sponsored" }
  | { readonly kind: "charged"; readonly amount: Amount }

/** A named part of a cost, such as `relayerTip`. */
export interface FeeItem {
  readonly name: string
  readonly amount: Amount
}

export interface ResolvedRecipient {
  readonly aztecAddress: AztecAddress
  readonly tag: Tag | null
}

/** Where tokens are sent to complete an action. */
export interface FundingAddress {
  readonly chain: ChainName
  readonly address: EvmAddress
}

/** Every quote names the steps the action takes, in order. */
interface QuoteBase {
  readonly legs: readonly LegPlan[]
  /** The action rejects a quote after this time. */
  readonly expiresAt: Timestamp
}

export interface LegPlan {
  readonly kind: LegKind
  readonly from: Location
  readonly to: Location
  /** A typical duration, when the network knows one. */
  readonly seconds: number | null
}

export interface RegistrationQuote extends QuoteBase {
  readonly tag: Tag
  readonly fee: Amount
  readonly funding: RegistrationFunding
  /** Tokens the funding address accepts. Empty when a paylink pays. */
  readonly accepted: readonly AcceptedToken[]
}

export interface RegistrationDetails {
  readonly tag: Tag
  readonly fee: Amount
  readonly funding: RegistrationFunding
  readonly accepted: readonly AcceptedToken[]
  /** Null while the network has not published it. */
  readonly fundingAddress: FundingAddress | null
  /** The tag is held for this account until then. */
  readonly reservedUntil: Timestamp | null
}

export interface PaymentQuote extends QuoteBase {
  readonly to: ResolvedRecipient
  readonly amount: Amount
  readonly memo: string | null
  readonly fee: Fee
}

export interface WithdrawalQuote extends QuoteBase {
  readonly to: EvmDestination
  /** Leaves the account. */
  readonly amount: Amount
  /** Arrives at `to`. */
  readonly received: TokenAmount
  readonly costs: readonly FeeItem[]
  readonly fee: Fee
}

export interface PaylinkCreateQuote extends QuoteBase {
  /** Can be shared now; it can be claimed once the operation succeeds. */
  readonly link: PaylinkUrl
  readonly amount: Amount
  readonly claimableFrom: Timestamp
  readonly claimableUntil: Timestamp
  readonly fee: Fee
}

/** Where a claim pays out, and what arrives there. */
export type PaylinkPayout =
  | { readonly kind: "account"; readonly to: ResolvedRecipient; readonly received: Amount }
  | { readonly kind: "chain"; readonly to: EvmDestination; readonly received: TokenAmount }

export interface PaylinkClaimQuote extends QuoteBase {
  readonly link: PaylinkUrl
  readonly amount: Amount
  readonly payout: PaylinkPayout
  readonly costs: readonly FeeItem[]
  readonly fee: Fee
}

export interface PaylinkRefundQuote extends QuoteBase {
  readonly link: PaylinkUrl
  readonly amount: Amount
  readonly fee: Fee
}

export interface AddPasskeyQuote extends QuoteBase {
  readonly passkey: Passkey
  /** Taken from the balance to pay for the change. */
  readonly cost: Amount
  /** The account's Aztec address once the change completes. Its funds move there. */
  readonly aztecAddress: AztecAddress
  /** Open paylinks of this account that the change takes back. */
  readonly paylinksTakenBack: number
}

export interface MigrationQuote extends QuoteBase {
  /** The account's Aztec address on the current rollup. */
  readonly aztecAddress: AztecAddress
  readonly moves: readonly Amount[]
}

export interface CollectionQuote extends QuoteBase {
  /** Found at the account's earlier Aztec addresses. Empty when there is nothing to move. */
  readonly found: readonly Amount[]
  readonly fee: Fee
}

export interface DepositDetails {
  readonly asset: AssetId
  readonly chain: ChainName
  /** Null until the address can safely receive funds. */
  readonly address: EvmAddress | null
  readonly accepted: readonly AcceptedToken[]
}

type Strip<Q> = Omit<Q, "legs" | "expiresAt">

export interface Actions {
  registration: {
    quote: RegistrationQuote
    details: RegistrationDetails
    result: { readonly tag: Tag; readonly nameHash: NameHash; readonly credited: Amount }
  }
  payment: {
    quote: PaymentQuote
    details: Strip<PaymentQuote>
    result: { readonly received: Amount }
  }
  withdrawal: {
    quote: WithdrawalQuote
    details: Strip<WithdrawalQuote>
    result: { readonly received: TokenAmount }
  }
  paylinkCreate: {
    quote: PaylinkCreateQuote
    details: Strip<PaylinkCreateQuote>
    result: { readonly link: PaylinkUrl }
  }
  paylinkClaim: {
    quote: PaylinkClaimQuote
    details: Strip<PaylinkClaimQuote>
    result: { readonly payout: PaylinkPayout }
  }
  paylinkRefund: {
    quote: PaylinkRefundQuote
    details: Strip<PaylinkRefundQuote>
    result: { readonly refunded: Amount }
  }
  addPasskey: {
    quote: AddPasskeyQuote
    details: Strip<AddPasskeyQuote>
    result: { readonly aztecAddress: AztecAddress; readonly passkeys: readonly Passkey[] }
  }
  migration: {
    quote: MigrationQuote
    details: Strip<MigrationQuote>
    result: { readonly aztecAddress: AztecAddress }
  }
  collection: {
    quote: CollectionQuote
    details: Strip<CollectionQuote>
    result: { readonly credited: readonly Amount[] }
  }
}

export type ActionKind = keyof Actions
export type OperationKind = ActionKind | "deposit"

export type Details<K extends OperationKind> = K extends ActionKind
  ? Actions[K]["details"]
  : DepositDetails

export type Result<K extends OperationKind> = K extends ActionKind
  ? Actions[K]["result"]
  : { readonly credited: Amount }

// Operations

export type OperationStatus = "pending" | "actionRequired" | "succeeded" | "failed"

export interface Operation<K extends OperationKind> {
  readonly id: OperationId
  readonly kind: K
  snapshot(): Promise<OperationSnapshot<K>>
  /** Yields the current snapshot, then each change. Ends after a final snapshot. */
  watch(): AsyncIterable<OperationSnapshot<K>>
  /** Continues an operation that waits for a signature. */
  resume(signer: Signer): Promise<OperationSnapshot<K>>
  /** Stops an operation that waits on funds or a signature and has moved no funds. */
  cancel(): Promise<void>
}

/** What every snapshot holds, whatever its status. */
export interface OperationSnapshotBase<K extends OperationKind> {
  readonly id: OperationId
  readonly kind: K
  /** Every step, in order. */
  readonly legs: readonly Leg[]
  /** The outcome can no longer change. */
  readonly final: boolean
  readonly details: Details<K>
  readonly createdAt: Timestamp
  readonly updatedAt: Timestamp
}

/** Without `K`, a union of every kind that narrows by `kind` and `status`. */
export type OperationSnapshot<K extends OperationKind = OperationKind> = K extends OperationKind
  ?
      | (OperationSnapshotBase<K> & { readonly status: "pending" })
      | (OperationSnapshotBase<K> & {
          readonly status: "actionRequired"
          readonly action: RequiredAction
        })
      | (OperationSnapshotBase<K> & { readonly status: "succeeded"; readonly result: Result<K> })
      | (OperationSnapshotBase<K> & {
          readonly status: "failed"
          readonly failure: ProtocolFailure
        })
  : never

/** An operation of any kind. Narrow it by `kind`. */
export type AnyOperation = { [K in OperationKind]: Operation<K> }[OperationKind]

/** A step that moves funds or changes the account. docs/protocol/v1.md defines each kind. */
export type LegKind = "transfer" | "exit" | "entry" | "relay" | "account" | (string & {})

export type LegStatus = "waiting" | "running" | "done" | "failed"

export interface Leg {
  readonly kind: LegKind
  readonly from: Location
  readonly to: Location
  readonly status: LegStatus
  readonly transactions: readonly TransactionRef[]
}

export interface TransactionRef {
  readonly at: Location
  readonly hash: TxHash
}

export type RequiredAction =
  /** Call `resume` with a signer for one of `credentialIds`. */
  | { readonly kind: "sign"; readonly credentialIds: readonly CredentialId[] }
  /** Send one accepted token to `address`. */
  | {
      readonly kind: "fund"
      readonly address: FundingAddress
      readonly accepted: readonly AcceptedToken[]
      readonly deadline: Timestamp | null
    }
  /** Submit `transaction` from any account on its chain to complete or recover the operation. */
  | { readonly kind: "submit"; readonly transaction: EvmTransaction }

export interface Operations {
  get(id: OperationId): Promise<AnyOperation | null>
  /** Newest first, including operations rebuilt from the chain on a new device. */
  list(
    query?: PageQuery & { readonly status?: readonly OperationStatus[] },
  ): Promise<Page<AnyOperation>>
}

// Errors

export type ErrorCategory =
  | "invalidInput"
  | "notFound"
  | "unavailable"
  | "rejected"
  | "conflict"
  | "insufficientFunds"
  | "limitExceeded"
  | "expired"
  | "cancelled"
  | "unsupported"
  | "internal"

export interface ProtocolFailure {
  readonly category: ErrorCategory
  /** A stable dotted code, such as `name.taken`. Handle an unknown code by its category. */
  readonly code: string
  readonly retryable: boolean
  /** The earliest useful retry, when the cause gives one. */
  readonly retryAt: Timestamp | null
}

/** What every member of the protocol rejects with. */
export type ProtocolError = Error & ProtocolFailure
