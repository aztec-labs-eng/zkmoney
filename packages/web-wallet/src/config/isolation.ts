import { keccak256, stringToHex } from "viem"

/**
 * Isolation groups: which L1 requests may travel together. The Desktop build gives each group its
 * own transport, so a JSON-RPC batch never names two groups; other builds ignore the group.
 */
export type IsolationGroup =
  | `deposit:${string}`
  | `withdrawal:${string}`
  | typeof ACCOUNT
  | typeof DEPOSIT_SCAN
  | typeof SHARED

/** Data that names no user: portal immutables, deployment tables, chain id, gas price. */
export const SHARED = "shared"

/** The deposit scan, whose log and balance reads name every tracked deposit address at once. */
export const DEPOSIT_SCAN = "deposits"

const ACCOUNT = "account"

/** One deposit (SIPA) address. */
export function depositGroup(address: string): IsolationGroup {
  return `deposit:${address.toLowerCase()}`
}

/** One withdrawal record, by its local id. */
export function withdrawalGroup(recordId: string): IsolationGroup {
  return `withdrawal:${recordId}`
}

/** The user's connected L1 account: registration, ENS, wagmi. */
export function accountGroup(): IsolationGroup {
  return ACCOUNT
}

const PATH_SAFE = /^[a-z]+(?::[A-Za-z0-9_-]{1,80})?$/

/**
 * The group as the launcher's `/svc/l1/<group>` path accepts it. An id outside that alphabet is
 * replaced by its hash, which keeps groups distinct; a kind outside it hashes the whole group.
 */
export function groupPath(group: IsolationGroup): string {
  if (PATH_SAFE.test(group)) return group
  const hash = (value: string) => keccak256(stringToHex(value)).slice(2, 42)
  const colon = group.indexOf(":")
  const kind = colon > 0 ? group.slice(0, colon) : ""
  return /^[a-z]+$/.test(kind) ? `${kind}:${hash(group.slice(colon + 1))}` : `group:${hash(group)}`
}

/** Whether this build keeps groups apart: the Desktop build alone. */
export function groupsIsolated(): boolean {
  return import.meta.env.VITE_DESKTOP_BUILD === "true"
}
