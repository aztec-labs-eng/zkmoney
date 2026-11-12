/**
 * zk.money protocol interface, version 1 (draft).
 *
 * The contract every zk.money wallet (web, mobile, CLI) programs against. These types fix its
 * shape; docs/protocol/v1.md specifies the behavior behind each member, and that behavior is part
 * of the contract.
 */

declare const brand: unique symbol
declare const stage: unique symbol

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

export type L1Address = Brand<Hex, "L1Address">
export type AztecAddress = Brand<Hex, "AztecAddress">
export type L1TxHash = Brand<Hex, "L1TxHash">
export type L2TxHash = Brand<Hex, "L2TxHash">

/** WebAuthn credential id, base64url. */
export type CredentialId = string
/** A payment link. Whoever holds it can claim its funds. */
export type PaylinkUrl = Brand<string, "PaylinkUrl">

/** A quantity of one asset in its smallest unit. */
export interface Amount {
  readonly asset: AssetId
  readonly value: bigint
}

// Network

export interface NetworkInfo {
  readonly id: NetworkId
  readonly l1ChainId: number
  /** The Aztec rollup the network runs on now. v1 behavior does not depend on it. */
  readonly rollupVersion: bigint
  /** Parent domain of every tag: tag `alice` is the name `alice.<nameDomain>`. */
  readonly nameDomain: string
  /** WebAuthn relying party every passkey of this network is created under. */
  readonly passkeyRpId: string
  readonly assets: readonly AssetInfo[]
  readonly limits: NetworkLimits
  readonly features: NetworkFeatures
}

export interface AssetInfo {
  readonly id: AssetId
  readonly symbol: string
  readonly decimals: number
  /** The most one transaction can move. An action may set a lower limit; `prepare` reports it. */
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
  /** Registration paid from a paylink rather than an L1 transfer. */
  readonly paylinkRegistration: boolean
}

export interface L1Token {
  readonly address: L1Address
  readonly symbol: string
  readonly decimals: number
}

/** A token an L1 funding address accepts, in that token's units. */
export interface AcceptedToken {
  readonly token: L1Token
  /** The least amount that completes the action. */
  readonly minimum: bigint
  /** The amount to ask the user for. It covers conversion slippage. */
  readonly suggested: bigint
}

/** An L1 transaction for the user to submit from any L1 account. */
export interface L1Transaction {
  readonly chainId: number
  readonly to: L1Address
  readonly data: Hex
  readonly value: bigint
}

// Platform ports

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

/** The platform's passkey prompt: WebAuthn in a browser, the OS passkey API on mobile. */
export interface PasskeyAuthenticator {
  /** Rejects with a `cancelled` ProtocolError when the user declines. */
  sign(request: SignatureRequest): Promise<PasskeyAssertion>
}

export interface SignatureRequest {
  readonly challenge: Uint8Array
  readonly allowCredentials: readonly CredentialId[]
  /** What the user approves, to word the prompt. An unknown value gets a generic prompt. */
  readonly purpose: OperationKind | (string & {})
}

export interface PasskeyAssertion {
  readonly credentialId: CredentialId
  readonly authenticatorData: Uint8Array
  readonly clientDataJSON: Uint8Array
  /** DER-encoded ECDSA P-256 signature, as WebAuthn returns it. */
  readonly signature: Uint8Array
  readonly userHandle?: Uint8Array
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
    readonly l1Rpc?: string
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
  readonly paylinks: PaylinkReader

  /** Creates an account controlled by a new passkey. */
  createAccount(input: CreateAccountInput): Promise<AccountAccess>
  /** Finds the account a passkey controls, on a device that holds nothing for it. */
  recoverAccount(input: RecoverAccountInput): Promise<RecoveryResult>
  /** Opens an account from a secret the platform kept. */
  openAccount(input: OpenAccountInput): Promise<Account>

  isProtocolError(error: unknown): error is ProtocolError
}

export interface CreateAccountInput {
  /** Created under `network.passkeyRpId`, with the PRF extension evaluated on `keys.prfSalts`. */
  readonly passkey: Passkey
  readonly prf: PrfOutputs
  /** Selects which PRF output the secret comes from. */
  readonly attachment: "platform" | "crossPlatform"
  readonly authenticator: PasskeyAuthenticator
}

export interface RecoverAccountInput {
  /** An assertion with the PRF extension evaluated on `keys.prfSalts`. */
  readonly assertion: PasskeyAssertion
  readonly prf: PrfOutputs
  readonly authenticator: PasskeyAuthenticator
  /** The tag the user says they hold. Lets the account report its tag; never needed to find it. */
  readonly tag?: Tag
}

export interface OpenAccountInput {
  readonly secret: MasterSecret
  readonly passkeys: readonly Passkey[]
  readonly authenticator: PasskeyAuthenticator
}

/** The platform keeps `secret` in its secure storage to open the account later. */
export interface AccountAccess {
  readonly account: Account
  readonly secret: MasterSecret
}

export type RecoveryResult =
  | ({ readonly status: "found" } & AccountAccess)
  /** No account exists for this passkey, so creating one is safe. */
  | { readonly status: "notFound" }

// Keys and names

/** Checks untrusted input. Each returns null for input that can never be valid on this network. */
export interface Parsers {
  /** Accepts `alice`, `@alice`, `alice.<nameDomain>` and `alice.zk.money`. */
  tag(input: string): Tag | null
  l1Address(input: string): L1Address | null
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
  readonly messagingAddress: L1Address
  /** The L1 account this network creates for the secret. `Account.l1Address` is authoritative. */
  readonly l1Account: L1Address
}

export interface Names {
  nameHash(tag: Tag): NameHash
  availability(tag: Tag): Promise<TagAvailability>
  /** Who holds a tag, and the address that pays them. */
  lookup(tag: Tag): Promise<TagLookup>
  /** The name an L1 account holds, as its hash. */
  nameOf(account: L1Address): Promise<NameHash | null>
}

/** `reserved`: another account is registering it. */
export type TagAvailability = "available" | "registered" | "reserved" | "blocked"

export type TagLookup =
  | { readonly status: "registered"; readonly record: AccountRecord }
  | { readonly status: "unregistered" }
  /** Registered on a rollup the network has left. It cannot receive until it migrates. */
  | { readonly status: "notUpgraded"; readonly l1Account: L1Address }

export interface AccountRecord {
  readonly tag: Tag
  readonly nameHash: NameHash
  readonly l1Account: L1Address
  readonly aztecAddress: AztecAddress
  readonly messagingAddress: L1Address
}

// Accounts

export interface Account {
  readonly l1Address: L1Address
  readonly aztecAddress: AztecAddress
  readonly messagingAddress: L1Address
  readonly passkeys: readonly Passkey[]

  status(): Promise<AccountStatus>
  balances(): Promise<readonly Balance[]>
  /** Funds this account received, newest first. */
  received(query?: PageQuery): Promise<Page<ReceivedPayment>>

  readonly registration: Registration
  readonly payments: Payments
  readonly paylinks: AccountPaylinks
  readonly deposits: Deposits
  readonly withdrawals: Withdrawals
  readonly operations: Operations

  /** Adds a passkey that can also control the account. */
  prepareAddPasskey(input: AddPasskeyInput): Promise<Draft<"addPasskey">>
  /** Moves the account to the network's current rollup. Needs status `migrationRequired`. */
  prepareMigration(): Promise<Draft<"migration">>

  /** Collects every approval a draft needs: the user's passkey and any network co-signature. */
  authorize<K extends ActionKind>(draft: Draft<K>): Promise<Authorized<K>>
  /**
   * Submits an authorized action and resolves once its operation is durable. Sending the same
   * action again returns that operation.
   */
  send<K extends ActionKind>(authorized: Authorized<K>): Promise<Operation<K>>

  /** Drops the secret from memory. Every later call rejects. */
  close(): Promise<void>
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
  | { readonly kind: "deposit"; readonly token: L1Address }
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

// Actions

export interface Registration {
  prepare(input: RegistrationInput): Promise<Draft<"registration">>
}

export interface RegistrationInput {
  readonly tag: Tag
  /** Default `{ kind: "l1Transfer" }`. */
  readonly funding?: RegistrationFunding
}

export type RegistrationFunding =
  | { readonly kind: "l1Transfer" }
  | { readonly kind: "paylink"; readonly link: PaylinkUrl }

export interface Payments {
  prepare(input: PaymentInput): Promise<Draft<"payment">>
}

export type Recipient = { readonly tag: Tag } | { readonly aztecAddress: AztecAddress }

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

export interface AccountPaylinks {
  prepareCreate(input: PaylinkCreateInput): Promise<Draft<"paylinkCreate">>
  prepareClaim(input: PaylinkClaimInput): Promise<Draft<"paylinkClaim">>
  /** Takes back the funds of a link this account created. */
  prepareRefund(input: { readonly link: PaylinkUrl }): Promise<Draft<"paylinkRefund">>
  /** Links this account created, newest first. */
  list(query?: PageQuery): Promise<Page<CreatedPaylink>>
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
  /** Gives the claimer one sponsored transaction, so they can cash out without an account. */
  readonly sponsorClaim?: boolean
}

export interface PaylinkClaimInput {
  readonly link: PaylinkUrl
  /** Default: this account. An L1 address cashes the link out to Ethereum. */
  readonly to?: { readonly l1Address: L1Address }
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

export interface PaylinkReader {
  /** Reads a link without spending it. */
  inspect(link: PaylinkUrl): Promise<PaylinkInfo>
}

export interface PaylinkInfo {
  readonly status: PaylinkStatus
  /** Null until the link's funds are on chain. */
  readonly amount: Amount | null
  readonly claimableFrom: Timestamp
  readonly claimableUntil: Timestamp
  readonly emailLocked: boolean
  readonly memo: string | null
  readonly senderTag: Tag | null
}

/**
 * `pending`: not claimable yet. `spent`: claimed or refunded. `retired`: made on a rollup the
 * network has left; only its creator can recover the funds.
 */
export type PaylinkStatus = "pending" | "claimable" | "spent" | "expired" | "retired"

export interface Deposits {
  /** Opens an L1 address that credits `asset` to this account. */
  open(asset: AssetId): Promise<Operation<"deposit">>
}

export interface Withdrawals {
  prepare(input: WithdrawalInput): Promise<Draft<"withdrawal">>
  /** A transaction that releases a proven withdrawal without the network's relayer. */
  releaseTransaction(id: OperationId, input: { readonly tipTo: L1Address }): Promise<L1Transaction>
}

export interface WithdrawalInput {
  readonly to: L1Address
  readonly amount: Amount
  /** Pays to release sooner, when the network offers it. */
  readonly fast?: boolean
}

export interface AddPasskeyInput {
  /** Created under `network.passkeyRpId`, with the PRF extension evaluated on `keys.prfSalts`. */
  readonly passkey: Passkey
  readonly prf: PrfOutputs
}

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

export interface RegistrationQuote {
  readonly tag: Tag
  readonly fee: Amount
  readonly funding: RegistrationFunding
  /** Tokens the funding address accepts. Empty when a paylink pays. */
  readonly accepted: readonly AcceptedToken[]
}

export interface RegistrationDetails extends RegistrationQuote {
  /** Known once the registration is authorized. */
  readonly fundingAddress: L1Address | null
  /** The tag is held for this account until then. */
  readonly reservedUntil: Timestamp | null
}

export interface PaymentQuote {
  readonly to: ResolvedRecipient
  readonly amount: Amount
  readonly memo: string | null
  readonly fee: Fee
}

export interface WithdrawalQuote {
  readonly to: L1Address
  /** Leaves the account. */
  readonly amount: Amount
  /** Arrives at `to`. */
  readonly received: Amount
  readonly costs: readonly FeeItem[]
  readonly fee: Fee
}

export interface PaylinkCreateQuote {
  /** Can be shared now; it can be claimed once the operation succeeds. */
  readonly link: PaylinkUrl
  readonly amount: Amount
  readonly claimableFrom: Timestamp
  readonly claimableUntil: Timestamp
  readonly fee: Fee
}

export interface PaylinkClaimQuote {
  readonly link: PaylinkUrl
  readonly amount: Amount
  /** Arrives at the destination. */
  readonly received: Amount
  readonly to: "account" | { readonly l1Address: L1Address }
  readonly costs: readonly FeeItem[]
  readonly fee: Fee
}

export interface PaylinkRefundQuote {
  readonly link: PaylinkUrl
  readonly amount: Amount
  readonly fee: Fee
}

export interface AddPasskeyQuote {
  readonly passkey: Passkey
  /** Taken from the balance to pay for the change. */
  readonly cost: Amount
  /** The account's Aztec address once the change completes. Its funds move there. */
  readonly aztecAddress: AztecAddress
  /** Open paylinks of this account that the change takes back. */
  readonly paylinksTakenBack: number
}

export interface MigrationQuote {
  /** The account's Aztec address on the current rollup. */
  readonly aztecAddress: AztecAddress
  readonly moves: readonly Amount[]
}

export interface DepositDetails {
  /** Null until the address can safely receive funds. */
  readonly address: L1Address | null
  readonly asset: AssetId
  readonly accepted: readonly AcceptedToken[]
}

export interface Actions {
  registration: {
    quote: RegistrationQuote
    details: RegistrationDetails
    result: { readonly tag: Tag; readonly nameHash: NameHash; readonly credited: Amount }
  }
  payment: { quote: PaymentQuote; details: PaymentQuote; result: { readonly txHash: L2TxHash } }
  withdrawal: {
    quote: WithdrawalQuote
    details: WithdrawalQuote
    result: { readonly received: Amount; readonly txHash: L1TxHash | null }
  }
  paylinkCreate: {
    quote: PaylinkCreateQuote
    details: PaylinkCreateQuote
    result: { readonly link: PaylinkUrl }
  }
  paylinkClaim: {
    quote: PaylinkClaimQuote
    details: PaylinkClaimQuote
    result: { readonly received: Amount }
  }
  paylinkRefund: {
    quote: PaylinkRefundQuote
    details: PaylinkRefundQuote
    result: { readonly refunded: Amount }
  }
  addPasskey: {
    quote: AddPasskeyQuote
    details: AddPasskeyQuote
    result: { readonly aztecAddress: AztecAddress; readonly passkeys: readonly Passkey[] }
  }
  migration: {
    quote: MigrationQuote
    details: MigrationQuote
    result: { readonly aztecAddress: AztecAddress }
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

/** A checked, priced action. Only the protocol creates one. */
export interface Draft<K extends ActionKind = ActionKind> {
  readonly [stage]: "draft"
  readonly kind: K
  readonly quote: Actions[K]["quote"]
  /** `authorize` rejects with `expired` after this time. */
  readonly expiresAt: Timestamp
}

/** An action with every approval it needs, to be sent once. Only the protocol creates one. */
export interface Authorized<K extends ActionKind = ActionKind> {
  readonly [stage]: "authorized"
  readonly kind: K
  readonly quote: Actions[K]["quote"]
  /** `send` rejects with `expired` after this time. */
  readonly expiresAt: Timestamp
}

// Operations

export type OperationStatus = "pending" | "actionRequired" | "succeeded" | "failed"

export interface Operation<K extends OperationKind = OperationKind> {
  readonly id: OperationId
  readonly kind: K
  snapshot(): Promise<OperationSnapshot<K>>
  /** Yields the current snapshot, then each change. Ends after a final snapshot. */
  watch(): AsyncIterable<OperationSnapshot<K>>
  /** Continues an operation that waits on the user, who must be able to answer a passkey prompt. */
  resume(): Promise<OperationSnapshot<K>>
  /** Stops an operation that waits on funds or approval and has moved no funds. */
  cancel(): Promise<void>
}

interface SnapshotBase<K extends OperationKind> {
  readonly id: OperationId
  readonly kind: K
  /** The current step, for display. docs/protocol/v1.md lists them; others can appear. */
  readonly phase: string
  /** Progress survives the app closing. */
  readonly durable: boolean
  /** The outcome can no longer change. */
  readonly final: boolean
  readonly details: Details<K>
  readonly transactions: readonly TransactionRef[]
  readonly createdAt: Timestamp
  readonly updatedAt: Timestamp
}

export type OperationSnapshot<K extends OperationKind = OperationKind> =
  | (SnapshotBase<K> & { readonly status: "pending" })
  | (SnapshotBase<K> & { readonly status: "actionRequired"; readonly action: RequiredAction })
  | (SnapshotBase<K> & { readonly status: "succeeded"; readonly result: Result<K> })
  | (SnapshotBase<K> & { readonly status: "failed"; readonly failure: ProtocolFailure })

export type TransactionRef =
  | { readonly layer: "l1"; readonly hash: L1TxHash }
  | { readonly layer: "l2"; readonly hash: L2TxHash }

export type RequiredAction =
  /** Call `resume` while the user can answer a passkey prompt. */
  | { readonly kind: "approve" }
  /** Send one accepted token to `address` on L1. */
  | {
      readonly kind: "fund"
      readonly address: L1Address
      readonly accepted: readonly AcceptedToken[]
      readonly deadline: Timestamp | null
    }
  /** Submit `transaction` from any L1 account to complete or recover the operation. */
  | { readonly kind: "submitL1"; readonly transaction: L1Transaction }

export interface Operations {
  get(id: OperationId): Promise<Operation | null>
  /** Newest first, including operations rebuilt from the chain on a new device. */
  list(
    query?: PageQuery & { readonly status?: readonly OperationStatus[] },
  ): Promise<Page<Operation>>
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
