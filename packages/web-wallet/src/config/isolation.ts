import { bytesToHex, keccak256, stringToHex } from "viem"

/**
 * Isolation groups: which L1 requests may travel together. With Tor on, the Desktop build gives each
 * group its own transport, so a JSON-RPC batch never names two groups, and a client made without a
 * group gets a new group of its own. Otherwise groups are ignored. Only long-running pollers use a
 * named group.
 */
export type IsolationGroup =
  | `deposit:${string}`
  | `withdrawal:${string}`
  | `once:${string}`
  | typeof ACCOUNT
  | typeof SHARED

/** Data that names no user and is worth batching: portal immutables, deployment tables. */
export const SHARED = "shared"

/** The user's connected L1 account, as wagmi reads it. */
export const ACCOUNT = "account"

/** One deposit (SIPA) address. */
export function depositGroup(address: string): IsolationGroup {
  return `deposit:${address.toLowerCase()}`
}

/** One withdrawal record, by its local id. */
export function withdrawalGroup(recordId: string): IsolationGroup {
  return `withdrawal:${recordId}`
}

/** A group of its own, for a client made without one. */
export function onceGroup(): IsolationGroup {
  return `once:${bytesToHex(crypto.getRandomValues(new Uint8Array(8))).slice(2)}`
}

/** A group the launcher's `/svc/l1/<group>` path accepts; its `L1_SERVICE.groupPattern` matches. */
export const GROUP_PATH = /^[a-z]+(?::[A-Za-z0-9_-]{1,80})?$/

/**
 * The group in a form the launcher's `/svc/l1/<group>` path accepts. If the part after the colon
 * has other characters, it is replaced by its hash, which keeps groups distinct. If the part before
 * the colon has other characters, the whole group is hashed.
 */
export function groupPath(group: IsolationGroup): string {
  if (GROUP_PATH.test(group)) return group
  const hash = (value: string) => keccak256(stringToHex(value)).slice(2, 42)
  const colon = group.indexOf(":")
  const kind = colon > 0 ? group.slice(0, colon) : ""
  return GROUP_PATH.test(kind) ? `${kind}:${hash(group.slice(colon + 1))}` : `group:${hash(group)}`
}
