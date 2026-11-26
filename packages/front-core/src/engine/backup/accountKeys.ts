import { WalletError } from "@obsidion/core/errors"
import { deriveBootstrapKey } from "../../oxide/oxideAccountKeys"
import { resolveOxideIdentity } from "../../oxide/oxideIdentityGeneration"
import { authKeyPubkeyHex } from "../../oxide/passkeyCredentialByTag"
import { envelopeSlot, parseKeyMetadata, type ParsedKeyMetadata } from "../../oxide/passkeyEnvelope"
import { generationAddresses } from "../page/generationAddresses"
import type { AuthenticatorRecord, Page, PasskeyPolicy, WalletPlatform } from "../page/page"
import type { KeyedSession } from "../registration/onboardingKeys"
import type { RegistrationPage } from "../registration/registrationFacts"
import type { Query, QueryFactory } from "../runtime/query"
import type { Session } from "../session/session"
import type { RecordSet } from "../store/persistentStore"
import type { ReadonlyStore } from "../store/store"
import type { BackupRotationRecord } from "./backupRotations"
import type { Address } from "viem"

/** A key's role on the account: the sign-up key, a backup, or a key read as neither. */
export type KeyRole = "sign-up" | "backup" | "unknown"

/** A key's passkey manager: one the provider table names, or a hardware key it does not. */
export type KeyProvider = { kind: "named"; name: string } | { kind: "security-key" }

export type AccountKeyRow = {
  pubkeyHex: string
  role: KeyRole
  signsHere: boolean
  /** The passkey manager, where this browser recorded it at creation. */
  provider?: KeyProvider
}

export type AccountKeys = {
  rows: AccountKeyRow[]
  authKeyCount: number
  /** The L1 account the keys are installed on. */
  owner: Address
  /** The key signing this session, hex. */
  session: string
}

/** What the key read reads of its session; a front passes its own, with more. */
export interface AccountKeysParts extends Pick<Session, "wallet" | "contractService"> {
  auth: KeyedSession["auth"]
  device: ReadonlyStore<{ passkeyMap: string | null }>
  page: RegistrationPage &
    Pick<Page, "oxideGenerations" | "readAuthKeys"> & {
      platform: Pick<WalletPlatform, "passkey" | "identityMap">
    }
}

/** The front-core reads the key list makes, which its tests replace. */
export interface AccountKeyReads {
  /** The L1 account the MSK's bootstrap owner names, verified against the session's addresses. */
  resolveOxideIdentity: typeof resolveOxideIdentity
  /** The MSK's bootstrap owner. */
  deriveBootstrapKey: (
    secretKey: Parameters<typeof deriveBootstrapKey>[0],
  ) => Pick<ReturnType<typeof deriveBootstrapKey>, "address">
}

const READS: AccountKeyReads = { resolveOxideIdentity, deriveBootstrapKey }

/** The sign-up passkey keeps its raw credential id; a backup passkey carries an envelope the opener accepts. */
export function keyRole(parsed: ParsedKeyMetadata): KeyRole {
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
  own: AccountKeysParts,
  address: string,
  signal: AbortSignal,
  reads: AccountKeyReads,
): Promise<AccountKeys | "unverified"> {
  const { page, auth, device } = own
  const keys = await auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked", "wallet locked")
  const [wallet, contractService] = await Promise.all([
    own.wallet.ready(signal),
    own.contractService.ready(signal),
  ])
  const generations = await page.oxideGenerations(wallet, contractService)
  const bootstrap = reads.deriveBootstrapKey(keys.secretKey).address
  const session = (await keys.authProvider.getPubkeys())
    .map((part) => part.toString("hex"))
    .join("")
  const identity = await reads.resolveOxideIdentity(
    generations,
    bootstrap,
    address,
    generationAddresses(page, `0x${session}`)(keys.secretKey, address),
  )
  // An account the catalog shows and does not verify, or none at all, is not registered; a read
  // that could not conclude is a failed read, so it gets a retry rather than that verdict.
  if (identity.kind === "unverified" || identity.kind === "none") return "unverified"
  if (identity.kind !== "verified") throw new WalletError("unknown", `identity ${identity.kind}`)
  const { entries, authKeyCount } = await page.readAuthKeys(identity.identity.account)
  const { passkey, identityMap } = page.platform
  const rows = entries.map((entry): AccountKeyRow => {
    const pubkeyHex = authKeyPubkeyHex(entry) ?? `${entry.key.qx.slice(2)}${entry.key.qy.slice(2)}`
    return {
      pubkeyHex,
      role: keyRole(parseKeyMetadata(entry.metadata)),
      signsHere: pubkeyHex === session,
      provider: providerFor(
        passkey,
        identityMap.authenticatorFor(device.get().passkeyMap, pubkeyHex),
      ),
    }
  })
  return { rows, authKeyCount, owner: identity.identity.account, session }
}

/** The manager this browser recorded for a key; a hardware key no table names is a security key. */
function providerFor(
  passkey: Pick<PasskeyPolicy, "providerName" | "isPhysicalOnly">,
  record: AuthenticatorRecord | undefined,
): KeyProvider | undefined {
  if (!record) return undefined
  const named = passkey.providerName(record.prfAaguid)
  if (named) return { kind: "named", name: named }
  const securityKey =
    record.securityKey ||
    record.authenticatorType === "security-key" ||
    Boolean(record.inferredTransports) ||
    passkey.isPhysicalOnly(record.transports)
  return securityKey ? { kind: "security-key" } : undefined
}

/**
 * The passkeys installed on the account at an L2 address, read from L1. Every subscribe reads
 * again while the last read stays on screen.
 */
export const accountKeys = (
  query: QueryFactory,
  own: AccountKeysParts,
  reads: AccountKeyReads = READS,
): Query<[address: string], AccountKeys | "unverified"> =>
  query<[address: string], AccountKeys | "unverified">("accountKeys", {
    load: (address, signal) => readAccountKeys(own, address, signal, reads),
    stale: 0,
  })

/**
 * Reads the account's keys again when a backup rotation is done: its key was installed well
 * before, so the read lists the backup. Returns the stop.
 */
export function readKeysOnDone(
  keys: ReturnType<typeof accountKeys>,
  rotations: ReadonlyStore<RecordSet<BackupRotationRecord>>,
  identity: Session["identity"],
): () => void {
  const count = () => rotations.get().records.filter((record) => record.phase === "done").length
  let done = count()
  return rotations.subscribe(() => {
    const before = done
    done = count()
    const address = identity.get().value?.address
    if (done > before && address) keys(address).refresh()
  })
}
