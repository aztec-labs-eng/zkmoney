// A v1 consumer, compiled by typecheck. A change to the interface that breaks a consumer written
// against v1 breaks this file. It switches exhaustively over closed unions, so new members fail.

import type {
  Account,
  AccountStatus,
  Amount,
  AnyOperation,
  ChainName,
  ErrorCategory,
  EvmDestination,
  Fee,
  Keys,
  LegStatus,
  Names,
  NewPasskey,
  Operation,
  OperationKind,
  Operations,
  OperationSnapshot,
  Parsers,
  PaylinkPayout,
  PaylinkStatus,
  PaylinkUrl,
  PaymentSource,
  ProtocolStorage,
  Quotes,
  RecoveryResult,
  RegistrationFunding,
  RequiredAction,
  Signer,
  Tag,
  TagAvailability,
  TagLookup,
  TokenAmount,
  ZkMoneyProtocolV1,
} from "../src/v1/index.js"

const closed = (value: never): never => value

export const protocolMembers: { [K in keyof ZkMoneyProtocolV1]?: true } = {
  interfaceVersion: true,
  implementation: true,
  network: true,
  parse: true,
  keys: true,
  names: true,
  quoteRegistration: true,
  registerAccount: true,
  recoverAccount: true,
  openAccount: true,
  inspectPaylink: true,
  quoteCashOutPaylink: true,
  cashOutPaylink: true,
  operations: true,
  isProtocolError: true,
}

export const accountMembers: { [K in keyof Account]?: true } = {
  l1Address: true,
  aztecAddress: true,
  messagingAddress: true,
  passkeys: true,
  status: true,
  balances: true,
  received: true,
  paylinks: true,
  operations: true,
  quotes: true,
  changeTag: true,
  addBackupPasskey: true,
  openDepositAddress: true,
  sendPayment: true,
  withdraw: true,
  createPaylink: true,
  claimPaylink: true,
  refundPaylink: true,
  migrate: true,
  collectFunds: true,
  close: true,
}

export const quoteMembers: { [K in keyof Quotes]?: true } = {
  addBackupPasskey: true,
  sendPayment: true,
  withdraw: true,
  createPaylink: true,
  claimPaylink: true,
  refundPaylink: true,
  migrate: true,
  collectFunds: true,
}

export const parserMembers: { [K in keyof Parsers]?: true } = {
  tag: true,
  evmAddress: true,
  aztecAddress: true,
  paylink: true,
  masterSecret: true,
}

export const keyMembers: { [K in keyof Keys]?: true } = {
  prfSalts: true,
  masterSecretFromPrf: true,
  deriveIdentity: true,
  deriveAztecAddress: true,
}

export const nameMembers: { [K in keyof Names]?: true } = {
  nameHash: true,
  availability: true,
  lookup: true,
  nameOf: true,
}

export const operationsMembers: { [K in keyof Operations]?: true } = {
  get: true,
  list: true,
}

export const operationMembers: { [K in keyof Operation<OperationKind>]?: true } = {
  id: true,
  kind: true,
  snapshot: true,
  watch: true,
  resume: true,
  cancel: true,
}

export function memoryStorage(): ProtocolStorage {
  const entries = new Map<string, Uint8Array>()
  return {
    get: async (key) => entries.get(key),
    keys: async (prefix) => [...entries.keys()].filter((key) => key.startsWith(prefix)),
    write: async (writes) => {
      for (const [key, value] of writes) {
        if (value === undefined) entries.delete(key)
        else entries.set(key, value)
      }
    },
  }
}

export function delegatingSigner(sign: Signer["sign"]): Signer {
  return { sign }
}

/** Waits until the operation succeeds, fails or needs the user. */
export async function settle<K extends OperationKind>(
  operation: Operation<K>,
): Promise<OperationSnapshot<K>> {
  let last = await operation.snapshot()
  for await (const snapshot of operation.watch()) {
    last = snapshot
    if (snapshot.status !== "pending") break
  }
  return last
}

/** Claims a link to a tag. Its inferred return type must reach only exported types. */
export async function claimToTag(
  account: Account,
  link: PaylinkUrl,
  tag: Tag | null,
  signer: Signer,
) {
  if (!tag) return null
  return settle(await account.claimPaylink({ link, to: { tag } }, signer))
}

/** Registers a new account and returns what the user must do to pay for its tag. */
export async function signUp(
  protocol: ZkMoneyProtocolV1,
  passkey: NewPasskey,
  wanted: string,
): Promise<RequiredAction | null> {
  const tag = protocol.parse.tag(wanted)
  if (tag === null || !canRegister(await protocol.names.availability(tag))) return null
  const quote = await protocol.quoteRegistration({ tag })
  const { registration } = await protocol.registerAccount({ ...passkey, tag }, { quote })
  const snapshot = await settle(registration)
  return snapshot.status === "actionRequired" ? snapshot.action : null
}

/** Signs in on a device that holds nothing, and returns the secret for the platform to keep. */
export async function signIn(
  protocol: ZkMoneyProtocolV1,
  signer: Signer,
  tag?: Tag,
): Promise<string | null> {
  const recovery: RecoveryResult = await protocol.recoverAccount(signer, tag ? { tag } : {})
  switch (recovery.status) {
    case "found":
      return recovery.secret
    case "notFound":
      return null
    default:
      return closed(recovery)
  }
}

/** Pays a tag the amount the user reviewed. */
export async function payTag(
  protocol: ZkMoneyProtocolV1,
  account: Account,
  wanted: string,
  amount: Amount,
  signer: Signer,
): Promise<boolean> {
  const tag = protocol.parse.tag(wanted)
  if (tag === null) return false
  const input = { to: { tag }, amount }
  const quote = await account.quotes.sendPayment(input)
  if (quote.to.tag !== tag) return false
  const snapshot = await settle(await account.sendPayment(input, signer, { quote }))
  return snapshot.status === "succeeded"
}

/** Withdraws to any chain the network pays out to, and signs again if the operation asks. */
export async function withdrawTo(
  protocol: ZkMoneyProtocolV1,
  account: Account,
  chain: ChainName,
  address: string,
  amount: Amount,
  signer: Signer,
): Promise<OperationSnapshot<"withdrawal"> | null> {
  const parsed = protocol.parse.evmAddress(address)
  const destination = protocol.network.chains.find((info) => info.name === chain)
  if (parsed === null || !destination?.payouts) return null
  const to: EvmDestination = { chain, address: parsed }
  const operation = await account.withdraw({ to, amount }, signer)
  const snapshot = await settle(operation)
  if (snapshot.status === "actionRequired" && snapshot.action.kind === "sign") {
    return operation.resume(signer)
  }
  return snapshot
}

/** Cashes a link out to Ethereum with no account. */
export async function cashOut(
  protocol: ZkMoneyProtocolV1,
  link: PaylinkUrl,
  to: EvmDestination,
): Promise<boolean> {
  if (!(await protocol.inspectPaylink(link)).sponsored) return false
  const quote = await protocol.quoteCashOutPaylink({ link, to })
  const snapshot = await settle(await protocol.cashOutPaylink({ link, to }, { quote }))
  return snapshot.status === "succeeded"
}

/** Creates a paylink and returns it once it can be claimed. */
export async function createPaylink(
  account: Account,
  amount: Amount,
  signer: Signer,
): Promise<string | null> {
  const snapshot = await settle(await account.createPaylink({ amount }, signer))
  return snapshot.status === "succeeded" ? snapshot.result.link : null
}

/** The address to show for a deposit, once it can receive funds. */
export async function depositAddress(account: Account, amount: Amount): Promise<string | null> {
  const snapshot = await settle(await account.openDepositAddress({ asset: amount.asset }))
  return snapshot.status === "actionRequired" && snapshot.action.kind === "fund"
    ? snapshot.action.address.address
    : null
}

/** What a withdrawal in the history delivered. */
export async function withdrawn(operation: AnyOperation): Promise<TokenAmount | null> {
  if (operation.kind !== "withdrawal") return null
  const snapshot = await operation.snapshot()
  return snapshot.status === "succeeded" ? snapshot.result.received : null
}

/** What a claim delivered, from a snapshot of any kind. */
export function claimed(snapshot: OperationSnapshot): bigint | null {
  if (snapshot.kind !== "paylinkClaim" || snapshot.status !== "succeeded") return null
  return describePayout(snapshot.result.payout)
}

export function describePayout(payout: PaylinkPayout): bigint {
  switch (payout.kind) {
    case "account":
      return payout.received.value
    case "chain":
      return payout.received.value
    default:
      return closed(payout)
  }
}

export function canRegister(availability: TagAvailability): boolean {
  switch (availability) {
    case "available":
      return true
    case "registered":
    case "reserved":
    case "blocked":
      return false
    default:
      return closed(availability)
  }
}

export function describeSource(source: PaymentSource): string {
  switch (source.kind) {
    case "account":
      return source.tag ?? source.aztecAddress
    case "deposit":
      return source.chain
    case "paylink":
      return source.kind
    default:
      return closed(source)
  }
}

export function describeFee(fee: Fee): bigint {
  switch (fee.kind) {
    case "sponsored":
      return 0n
    case "charged":
      return fee.amount.value
    default:
      return closed(fee)
  }
}

export function describeFunding(funding: RegistrationFunding): string {
  switch (funding.kind) {
    case "transfer":
      return funding.chain
    case "paylink":
      return funding.link
    default:
      return closed(funding)
  }
}

export function describeKind(kind: OperationKind): string {
  switch (kind) {
    case "registration":
    case "payment":
    case "withdrawal":
    case "paylinkCreate":
    case "paylinkClaim":
    case "paylinkRefund":
    case "addPasskey":
    case "migration":
    case "collection":
    case "deposit":
      return kind
    default:
      return closed(kind)
  }
}

export function describeLookup(lookup: TagLookup): string {
  switch (lookup.status) {
    case "registered":
      return lookup.record.aztecAddress
    case "unregistered":
      return "unregistered"
    case "notUpgraded":
      return lookup.l1Account
    default:
      return closed(lookup)
  }
}

export function describeStatus(status: AccountStatus): string {
  switch (status.kind) {
    case "unregistered":
      return status.kind
    case "registering":
      return status.operation
    case "registered":
    case "migrationRequired":
      return status.tag ?? status.nameHash
    case "outdated":
      return String(status.passkeys.length)
    default:
      return closed(status)
  }
}

export function describeAction(action: RequiredAction): string {
  switch (action.kind) {
    case "sign":
      return action.credentialIds.join(",")
    case "fund":
      return action.address.address
    case "submit":
      return action.transaction.to
    default:
      return closed(action)
  }
}

export function describeSnapshot(snapshot: OperationSnapshot): string {
  switch (snapshot.status) {
    case "pending":
      return snapshot.legs.map((leg) => `${leg.kind}:${describeLeg(leg.status)}`).join(" ")
    case "actionRequired":
      return describeAction(snapshot.action)
    case "succeeded":
      return snapshot.final ? "final" : "included"
    case "failed":
      return snapshot.failure.code
    default:
      return closed(snapshot)
  }
}

export function describeLeg(status: LegStatus): string {
  switch (status) {
    case "waiting":
    case "running":
      return "open"
    case "done":
    case "failed":
      return "closed"
    default:
      return closed(status)
  }
}

export function canClaim(status: PaylinkStatus): boolean {
  switch (status) {
    case "claimable":
      return true
    case "pending":
    case "spent":
    case "expired":
    case "retired":
      return false
    default:
      return closed(status)
  }
}

export function retryLater(category: ErrorCategory): boolean {
  switch (category) {
    case "unavailable":
    case "limitExceeded":
      return true
    case "invalidInput":
    case "notFound":
    case "rejected":
    case "conflict":
    case "insufficientFunds":
    case "expired":
    case "cancelled":
    case "unsupported":
    case "internal":
      return false
    default:
      return closed(category)
  }
}
