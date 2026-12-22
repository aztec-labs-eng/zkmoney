import { WalletError } from "@obsidion/core/errors"
import {
  authKeyPubkeyHex,
  deriveBootstrapKey,
  envelopeSlot,
  parseKeyMetadata,
  resolveOxideIdentity,
  type AuthenticatorRecord,
  type BackupRotationRecord,
  type KeyedSession,
  type Page,
  type ParsedKeyMetadata,
  type PasskeyPolicy,
  type Query,
  type QueryFactory,
  type Ready,
  type ReadonlyStore,
  type RecordSet,
  type RegistrationPage,
  type Session,
  type WalletPlatform,
  generationAddresses,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"
import type { AccountHistory } from "./accountHistory"
import type { backupAddReleases } from "./backupAddTime"

export type KeyLabel = "Sign-up" | "Backup" | "Unknown key"

export type Row = {
  pubkeyHex: string
  label: KeyLabel
  signsHere: boolean
  provider?: string
}

export type AccountKeys = {
  rows: Row[]
  authKeyCount: number
  owner: Address
  session: string
}

export interface AccountKeysParts extends Pick<Session, "wallet" | "contractService"> {
  auth: KeyedSession["auth"]
  device: ReadonlyStore<{ passkeyMap: string | null }>
  page: RegistrationPage &
    Pick<Page, "oxideGenerations" | "readAuthKeys"> & {
      platform: Pick<WalletPlatform, "passkey" | "identityMap">
    }
}

export interface AccountKeyReads {
  resolveOxideIdentity: typeof resolveOxideIdentity
  deriveBootstrapKey: (
    secretKey: Parameters<typeof deriveBootstrapKey>[0],
  ) => Pick<ReturnType<typeof deriveBootstrapKey>, "address">
}

const READS: AccountKeyReads = { resolveOxideIdentity, deriveBootstrapKey }

export function keyLabel(parsed: ParsedKeyMetadata): KeyLabel {
  if (parsed.kind === "credential-id") return "Sign-up"
  if (parsed.kind !== "envelope-prefixed") return "Unknown key"
  try {
    envelopeSlot(parsed.envelope)
    return "Backup"
  } catch {
    return "Unknown key"
  }
}

async function readAccountKeys(
  own: AccountKeysParts,
  { wallet, contractService }: Ready<Pick<AccountKeysParts, "wallet" | "contractService">>,
  address: string,
  reads: AccountKeyReads,
): Promise<AccountKeys | "unverified"> {
  const { page, auth, device } = own
  const keys = await auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked", "wallet locked")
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
  if (identity.kind === "unverified" || identity.kind === "none") return "unverified"
  if (identity.kind !== "verified") throw new WalletError("unknown", `identity ${identity.kind}`)
  const { entries, authKeyCount } = await page.readAuthKeys(identity.identity.account)
  const { passkey, identityMap } = page.platform
  const rows = entries.map((entry): Row => {
    const pubkeyHex = authKeyPubkeyHex(entry) ?? `${entry.key.qx.slice(2)}${entry.key.qy.slice(2)}`
    return {
      pubkeyHex,
      label: keyLabel(parseKeyMetadata(entry.metadata)),
      signsHere: pubkeyHex === session,
      provider: providerFor(
        passkey,
        identityMap.authenticatorFor(device.get().passkeyMap, pubkeyHex),
      ),
    }
  })
  return { rows, authKeyCount, owner: identity.identity.account, session }
}

function providerFor(
  passkey: Pick<PasskeyPolicy, "providerName" | "isPhysicalOnly">,
  record: AuthenticatorRecord | undefined,
): string | undefined {
  if (!record) return undefined
  const named = passkey.providerName(record.prfAaguid)
  if (named) return named
  const securityKey =
    record.securityKey ||
    record.authenticatorType === "security-key" ||
    Boolean(record.inferredTransports) ||
    passkey.isPhysicalOnly(record.transports)
  return securityKey ? "Security key" : undefined
}

export const accountKeys = (
  query: QueryFactory,
  own: AccountKeysParts,
  reads: AccountKeyReads = READS,
): Query<[address: string], AccountKeys | "unverified"> => {
  const needs = { wallet: own.wallet, contractService: own.contractService }
  return query<[address: string], AccountKeys | "unverified", typeof needs>("accountKeys", {
    needs,
    load: (address, _signal, ready) => readAccountKeys(own, ready, address, reads),
    stale: 0,
  })
}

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

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    accountKeys: ReturnType<typeof accountKeys>
    backupAddRelease: ReturnType<typeof backupAddReleases>
    accountHistory: ReadonlyStore<AccountHistory>
  }
}
