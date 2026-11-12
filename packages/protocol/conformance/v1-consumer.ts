// A v1 consumer, compiled by typecheck. A change to the interface that breaks a consumer written
// against v1 breaks this file. It switches exhaustively over closed unions, so new members fail.

import type {
  Account,
  AccountStatus,
  Amount,
  CreateAccountInput,
  ErrorCategory,
  L1Address,
  Operation,
  OperationKind,
  OperationSnapshot,
  PasskeyAuthenticator,
  PaylinkStatus,
  ProtocolStorage,
  RequiredAction,
  TagLookup,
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
  paylinks: true,
  createAccount: true,
  recoverAccount: true,
  openAccount: true,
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
  registration: true,
  payments: true,
  paylinks: true,
  deposits: true,
  withdrawals: true,
  operations: true,
  prepareAddPasskey: true,
  prepareMigration: true,
  authorize: true,
  send: true,
  close: true,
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

export function delegatingAuthenticator(sign: PasskeyAuthenticator["sign"]): PasskeyAuthenticator {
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

/** Creates an account and starts registering a tag. Returns what the user must do to pay for it. */
export async function signUp(
  protocol: ZkMoneyProtocolV1,
  input: CreateAccountInput,
  wanted: string,
): Promise<RequiredAction | null> {
  const tag = protocol.parse.tag(wanted)
  if (tag === null || (await protocol.names.availability(tag)) !== "available") return null
  const { account } = await protocol.createAccount(input)
  const draft = await account.registration.prepare({ tag })
  const snapshot = await settle(await account.send(await account.authorize(draft)))
  return snapshot.status === "actionRequired" ? snapshot.action : null
}

/** Pays a tag. Returns the L2 transaction hash once the payment is included. */
export async function payTag(
  protocol: ZkMoneyProtocolV1,
  account: Account,
  wanted: string,
  amount: Amount,
): Promise<string | null> {
  const tag = protocol.parse.tag(wanted)
  if (tag === null) return null
  const draft = await account.payments.prepare({ to: { tag }, amount })
  if (draft.quote.to.tag !== tag) return null
  const snapshot = await settle(await account.send(await account.authorize(draft)))
  return snapshot.status === "succeeded" ? snapshot.result.txHash : null
}

/** Withdraws to L1, and gives the release transaction when the relayer has not released it. */
export async function withdraw(
  account: Account,
  to: L1Address,
  amount: Amount,
): Promise<OperationSnapshot<"withdrawal">> {
  const draft = await account.withdrawals.prepare({ to, amount })
  const operation = await account.send(await account.authorize(draft))
  const snapshot = await settle(operation)
  if (snapshot.status === "actionRequired" && snapshot.action.kind === "approve") {
    return operation.resume()
  }
  return snapshot
}

/** Creates a paylink and returns it once it can be claimed. */
export async function createPaylink(account: Account, amount: Amount): Promise<string | null> {
  const draft = await account.paylinks.prepareCreate({ amount })
  const snapshot = await settle(await account.send(await account.authorize(draft)))
  return snapshot.status === "succeeded" ? snapshot.result.link : null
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
    case "approve":
      return action.kind
    case "fund":
      return action.address
    case "submitL1":
      return action.transaction.to
    default:
      return closed(action)
  }
}

export function describeSnapshot(snapshot: OperationSnapshot): string {
  switch (snapshot.status) {
    case "pending":
      return snapshot.phase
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
