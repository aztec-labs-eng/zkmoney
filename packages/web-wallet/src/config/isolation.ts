import { desktopTorEnabled } from "../platform/desktopBridge"

/**
 * Isolation groups: which L1 requests may travel together. With Tor on, the Desktop build gives each
 * group its own transport, so a JSON-RPC batch never names two groups, and a client made without a
 * group gets a new group of its own. Otherwise groups are ignored. Only long-running pollers use a
 * named group.
 */
export type IsolationGroup =
  | `deposit:${string}`
  | `withdrawal:${string}`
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

/**
 * Whether groups are kept apart: in the Desktop build with Tor on. With Tor off every request
 * leaves from one IP, so splitting them only adds load.
 */
export function groupsIsolated(): boolean {
  return import.meta.env.VITE_DESKTOP_BUILD === "true" && desktopTorEnabled()
}
