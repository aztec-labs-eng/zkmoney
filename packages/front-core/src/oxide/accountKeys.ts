import type { Address } from "viem"
import { WalletError } from "../engine/errors"
import type { Query, QueryFactory, QueryState } from "../engine/runtime/query"
import type { OxideIdentityOutcome } from "./oxideIdentityGeneration"
import type { OxideL1Reader } from "./oxideRegistration"
import { MAX_PASSKEY_CANDIDATES, authKeyPubkeyHex } from "./passkeyCredentialByTag"
import { envelopeSlot, parseKeyMetadata, type ParsedKeyMetadata } from "./passkeyEnvelope"

/** What a key on the account is: the sign-up passkey, a backup, or a key neither layout names. */
export type AccountKeyRole = "sign-up" | "backup" | "unknown"

export type AccountKeyRow = {
  pubkeyHex: string
  role: AccountKeyRole
  /** The key signing this session. */
  signsHere: boolean
  /** The passkey manager, where this device recorded it. */
  provider?: string
}

export type AccountKeys = {
  /** At most {@link MAX_PASSKEY_CANDIDATES}, in on-chain order. */
  rows: AccountKeyRow[]
  authKeyCount: number
  /** The L1 account the keys are installed on. */
  owner: Address
  /** The key signing this session, hex. */
  session: string
}

/** The account's keys, or `unverified` while no registered account is at the address. */
export type AccountKeysQuery = Query<[address: string], AccountKeys | "unverified">

/** The key list as a sheet shows it: undefined while its read is out. */
export type KeyList = AccountKeys | "unreadable" | "unverified" | undefined

/** What a front supplies the key read: its account resolution, its L1 reads and its session. */
export interface AccountKeysPorts {
  /** The L1 account at an L2 address, as the front's generation catalog resolves it. */
  identity(address: string, signal: AbortSignal): Promise<OxideIdentityOutcome>
  reader: Pick<OxideL1Reader, "readAuthKeysCounted">
  /** The key signing this session, as 64-byte hex. */
  sessionPubkey(): Promise<string>
  /** The passkey manager this device recorded for a key, when it recorded one. */
  providerFor(pubkeyHex: string): string | undefined
}

/** The sign-up passkey keeps its raw credential id; a backup passkey carries an envelope the opener accepts. */
export function keyRole(parsed: ParsedKeyMetadata): AccountKeyRole {
  if (parsed.kind === "credential-id") return "sign-up"
  if (parsed.kind !== "envelope-prefixed") return "unknown"
  try {
    envelopeSlot(parsed.envelope)
    return "backup"
  } catch {
    return "unknown"
  }
}

async function readAccountKeys(
  ports: AccountKeysPorts,
  address: string,
  signal: AbortSignal,
): Promise<AccountKeys | "unverified"> {
  const session = await ports.sessionPubkey()
  const identity = await ports.identity(address, signal)
  // An account the catalog shows and does not verify, or none at all, is not registered; a read
  // that could not conclude is a failed read, so it gets a retry rather than that verdict.
  if (identity.kind === "unverified" || identity.kind === "none") return "unverified"
  if (identity.kind !== "verified") throw new WalletError("unknown", `identity ${identity.kind}`)
  const owner = identity.identity.account
  const { entries, authKeyCount } = await ports.reader.readAuthKeysCounted(
    owner,
    MAX_PASSKEY_CANDIDATES,
  )
  const rows = entries.map((entry): AccountKeyRow => {
    const pubkeyHex = authKeyPubkeyHex(entry) ?? `${entry.key.qx.slice(2)}${entry.key.qy.slice(2)}`
    const provider = ports.providerFor(pubkeyHex)
    return {
      pubkeyHex,
      role: keyRole(parseKeyMetadata(entry.metadata)),
      signsHere: pubkeyHex === session,
      ...(provider && { provider }),
    }
  })
  return { rows, authKeyCount, owner, session }
}

/**
 * The passkeys installed on the account at an L2 address, read from L1. Every subscribe reads
 * again while the last read stays on screen.
 */
export const accountKeys = (query: QueryFactory, ports: AccountKeysPorts): AccountKeysQuery =>
  query<[address: string], AccountKeys | "unverified">("accountKeys", {
    load: (address, signal) => readAccountKeys(ports, address, signal),
    stale: 0,
  })

/**
 * The key list over the read's `state`. `waiting` is the state a retry, or a sheet opened over a
 * failed read, waits to see replaced: until then its read is out. Keys whose last re-read failed
 * stay hidden until the next read lands. `refreshing` marks a list shown while it is read again.
 */
export function selectKeyList(
  state: QueryState<AccountKeys | "unverified">,
  waiting?: QueryState<AccountKeys | "unverified">,
): { keys: KeyList; refreshing: boolean } {
  const settled =
    state !== waiting &&
    !(state.status === "ready" && state.error !== undefined && state.refreshing)
  if (!settled || state.status === "pending") return { keys: undefined, refreshing: false }
  if (state.status === "failed" || state.error !== undefined)
    return { keys: "unreadable", refreshing: false }
  return { keys: state.value, refreshing: state.refreshing }
}
