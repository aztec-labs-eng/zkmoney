import {
  WalletError,
  withFeePayer,
  type Database,
  type RememberedAccount,
  type WalletKey as KeyOfWallet,
  type Write,
  type StoredRecoveryMetadata,
} from "@obsidion/front-core"
import { base64UrlToBytes, type AccountKey } from "@obsidion/passkey-web"
import { bytesToHex, type Hex } from "viem"
import type { FeePayerEntry, RecoveryMetadata } from "@obsidion/sdk"
import { DEVICE_KEYS } from "../storage/deviceKeys"
import { readFromOtherDatabases } from "../storage/walletStorage"
const MAP_VERSION = 1
const MAP_KEY = DEVICE_KEYS.passkeyMap

export type PasskeyAnswer = "remote" | "local"

type StoredEntry = StoredRecoveryMetadata & {
  rpId: string
  createdAt: number
  usertag?: string
  answered?: PasskeyAnswer
  usedAt?: number
}
type StoredMap = { version: number; entries: Record<string, StoredEntry> }

function parseMap(raw: string | null): StoredMap | undefined {
  try {
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as StoredMap
    return parsed?.entries && typeof parsed.entries === "object" ? parsed : undefined
  } catch {
    return undefined
  }
}

const entriesOf = (map: string | null): Record<string, StoredEntry | undefined> =>
  parseMap(map)?.entries ?? {}

function writable(raw: string | null | undefined): StoredMap {
  const parsed = parseMap(raw ?? null)
  return parsed?.version === MAP_VERSION && !Array.isArray(parsed.entries)
    ? parsed
    : { version: MAP_VERSION, entries: {} }
}

function editMap(
  db: Database,
  edit: (map: StoredMap) => boolean | void,
  stillOwns?: () => boolean,
): Promise<void> {
  return db.write((w) => stageMap(w, (map) => (stillOwns && !stillOwns() ? false : edit(map))))
}

async function stageMap(w: Write, edit: (map: StoredMap) => boolean | void): Promise<void> {
  const map = writable(await w.get(MAP_KEY))
  if (edit(map) === false) return
  w.put(MAP_KEY, JSON.stringify(map))
}

const editEntry = (
  db: Database,
  rpId: string,
  credentialId: string,
  change: (entry: StoredEntry) => StoredEntry | false,
  stillOwns?: () => boolean,
) =>
  editMap(
    db,
    (map) => {
      const entry = map.entries[credentialId]
      const next = entry?.rpId === rpId && change(entry)
      if (!next) return false
      map.entries[credentialId] = next
    },
    stillOwns,
  )

const normalKey = (hex: string) => hex.replace(/^0x/i, "").toLowerCase()

function refuseForeignSet(meta: StoredRecoveryMetadata): void {
  if (meta.passkeySet && !meta.passkeySet.some((k) => normalKey(k) === normalKey(meta.pubkey))) {
    throw new WalletError("invariant", "the passkey set does not contain the record's own key")
  }
}

export function opensWallet(record: Pick<RecoveryMetadata, "isMskRoot" | "backup">): boolean {
  return record.isMskRoot || record.backup !== undefined
}

export function hasOpeningBreadcrumb(map: string | null, rpId: string): boolean {
  return Object.values(entriesOf(map)).some((e) => e?.rpId === rpId && opensWallet(e))
}

export function recordAddress(
  map: string | null,
  rpId: string,
  credentialId: string,
): string | undefined {
  const entry = entriesOf(map)[credentialId]
  return (entry?.rpId === rpId && entry.l2Address) || undefined
}

export function accountBackupFor(
  map: string | null,
  rpId: string,
  l2Address: string,
):
  | {
      pubkeyHex: string
      credentialId: Hex
      envelope: Hex
      pointer?: Hex
      nonDiscoverable?: true
      userHandle?: string
    }
  | undefined {
  const wanted = l2Address.toLowerCase()
  const entry = Object.values(entriesOf(map)).find(
    (e): e is StoredEntry & { backup: NonNullable<StoredEntry["backup"]> } =>
      e?.rpId === rpId && e.backup !== undefined && e.l2Address.toLowerCase() === wanted,
  )
  if (!entry) return undefined
  return {
    pubkeyHex: entry.pubkey,
    credentialId: bytesToHex(base64UrlToBytes(entry.credentialId)),
    envelope: entry.backup.envelope as Hex,
    ...(entry.backup.pointer && { pointer: entry.backup.pointer as Hex }),
    ...(entry.nonDiscoverable && { nonDiscoverable: true }),
    ...(entry.userHandle && { userHandle: entry.userHandle }),
  }
}

export function accountRootFor(
  map: string | null,
  rpId: string,
  l2Address: string,
): string | undefined {
  const wanted = l2Address.toLowerCase()
  return Object.values(entriesOf(map)).find(
    (e) =>
      e?.rpId === rpId &&
      e.isMskRoot &&
      e.backup === undefined &&
      e.l2Address?.toLowerCase() === wanted,
  )?.credentialId
}

export const hasRecordFor = (map: string | null, rpId: string, credentialId: string): boolean =>
  recordAddress(map, rpId, credentialId) !== undefined

export type AnswerRecord = Pick<
  StoredEntry,
  "answered" | "prfAaguid" | "transports" | "inferredTransports"
>

export function answerRecordFor(
  map: string | null,
  credentialId: string,
): AnswerRecord | undefined {
  return entriesOf(map)[credentialId]
}

export type BackupRecord = Pick<
  StoredEntry,
  "backupEligible" | "securityKey" | "backup" | "passkeySet" | "prfAaguid"
>

export function backupRecordFor(
  map: string | null,
  credentialId: string,
): BackupRecord | undefined {
  return entriesOf(map)[credentialId]
}

export function usertagFor(
  map: string | null,
  rpId: string,
  credentialId: string,
): string | undefined {
  const entry = entriesOf(map)[credentialId]
  return entry?.rpId === rpId ? entry.usertag : undefined
}

export function userHandleFor(
  map: string | null,
  rpId: string,
  credentialId: string,
): string | undefined {
  const entry = entriesOf(map)[credentialId]
  return entry?.rpId === rpId ? entry.userHandle : undefined
}

export type AuthenticatorRecord = Pick<
  StoredEntry,
  "prfAaguid" | "authenticatorType" | "securityKey" | "transports" | "inferredTransports" | "usedAt"
>

export function authenticatorFor(
  map: string | null,
  pubkeyHex: string,
): AuthenticatorRecord | undefined {
  const key = normalKey(pubkeyHex)
  return Object.values(entriesOf(map)).find(
    (e) => typeof e?.pubkey === "string" && normalKey(e.pubkey) === key,
  )
}

export type { RememberedAccount }

export type WalletKey = KeyOfWallet<AccountKey>

export function walletKeysFor(
  map: string | null,
  rpId: string,
  credentialId: string,
): WalletKey[] | undefined {
  const entries = entriesOf(map)
  const own = entries[credentialId]
  if (!wellFormedUnder(own, rpId) || !opensWallet(own)) return undefined
  const address = own.l2Address.toLowerCase()
  const opening = Object.values(entries).filter(
    (e): e is WellFormedEntry =>
      wellFormedUnder(e, rpId) && opensWallet(e) && e.l2Address.toLowerCase() === address,
  )
  const set = [...new Set((own.passkeySet ?? [own.pubkey]).map(normalKey))]
  return set.map((pubkeyHex) => {
    const e =
      normalKey(own.pubkey) === pubkeyHex
        ? own
        : opening.find((r) => normalKey(r.pubkey) === pubkeyHex)
    return e ? { pubkeyHex, record: accountKeyOf(e) } : { pubkeyHex }
  })
}

type WellFormedEntry = StoredEntry & { credentialId: string; pubkey: string; l2Address: string }

const wellFormedUnder = (e: StoredEntry | undefined, rpId: string): e is WellFormedEntry =>
  e?.rpId === rpId &&
  typeof e.credentialId === "string" &&
  typeof e.pubkey === "string" &&
  typeof e.l2Address === "string" &&
  Boolean(e.l2Address)

const accountKeyOf = (e: WellFormedEntry): AccountKey => ({
  credentialId: e.credentialId,
  backup: e.backup !== undefined,
  ...(e.prfAaguid ? { aaguid: e.prfAaguid } : {}),
  ...(typeof e.usedAt === "number" ? { usedAt: e.usedAt } : {}),
})

export function listUsertagCandidates(map: string | null, rpId: string): RememberedAccount[] {
  return candidatesIn(parseMap(map), rpId, opensWallet)
}

export async function listRetiredUsertagCandidates(rpId: string): Promise<RememberedAccount[]> {
  const maps = await readFromOtherDatabases(MAP_KEY)
  return maps.flatMap((raw) => candidatesIn(parseMap(raw), rpId, (e) => Boolean(e.isMskRoot)))
}

export type RetiredRecord = StoredRecoveryMetadata & { usertag?: string }

export function openingRecordIn(
  raw: string | undefined,
  rpId: string,
  credentialId: string,
): RetiredRecord | undefined {
  const entry = parseMap(raw ?? null)?.entries[credentialId]
  if (entry?.rpId !== rpId || !opensWallet(entry) || typeof entry.pubkey !== "string") return
  const set: unknown = entry.passkeySet ?? [entry.pubkey]
  if (!Array.isArray(set) || !set.every((key) => typeof key === "string")) return
  return set.map(normalKey).includes(normalKey(entry.pubkey)) ? entry : undefined
}

const createdAt = (e: StoredEntry) => (typeof e.createdAt === "number" ? e.createdAt : 0)

function candidatesIn(
  map: StoredMap | undefined,
  rpId: string,
  admits: (e: StoredEntry) => boolean,
): RememberedAccount[] {
  return Object.values(map?.entries ?? {})
    .filter(
      (e): e is WellFormedEntry & { usertag: string } =>
        wellFormedUnder(e, rpId) &&
        admits(e) &&
        typeof e.usertag === "string" &&
        Boolean(e.usertag),
    )
    .sort((a, b) => createdAt(b) - createdAt(a))
    .map((e) => ({
      credentialId: e.credentialId,
      pubkeyHex: normalKey(e.pubkey),
      l2Address: e.l2Address,
      usertag: e.usertag,
      backup: e.backup !== undefined,
    }))
}

export function rememberUsertag(
  db: Database,
  rpId: string,
  credentialId: string,
  usertag: string,
  stillOwns?: () => boolean,
): Promise<void> {
  return editEntry(
    db,
    rpId,
    credentialId,
    (entry) => entry.usertag !== usertag && { ...entry, usertag },
    stillOwns,
  )
}

export class WebPasskeyIdentityMap {
  constructor(
    private readonly db: Database,
    private readonly rpId: string,
    private readonly now: () => number,
  ) {}

  private async load(): Promise<StoredMap> {
    return writable(await this.db.get(MAP_KEY))
  }

  async upsert(meta: StoredRecoveryMetadata, stillOwns?: () => boolean): Promise<void> {
    refuseForeignSet(meta)
    await editMap(this.db, (map) => this.merge(map, meta), stillOwns)
  }

  async upsertIn(w: Write, metas: readonly StoredRecoveryMetadata[]): Promise<void> {
    metas.forEach(refuseForeignSet)
    await stageMap(w, (map) => {
      for (const meta of metas) this.merge(map, meta)
    })
  }

  private merge(map: StoredMap, meta: StoredRecoveryMetadata): void {
    const stored = map.entries[meta.credentialId]
    const previous = stored?.rpId === this.rpId ? stored : undefined
    const {
      inferredTransports: _,
      transports: incoming,
      backupEligible: flag,
      backup: _backup,
      ...record
    } = meta
    const transports = previous?.transports ?? incoming
    const backupEligible = previous?.backupEligible ?? flag
    const { backup: _stored, ...kept } = previous ?? {}
    map.entries[meta.credentialId] = {
      ...kept,
      ...record,
      ...(transports ? { transports } : {}),
      ...(backupEligible !== undefined ? { backupEligible } : {}),
      ...(meta.backup ? { backup: meta.backup, isMskRoot: false } : {}),
      rpId: this.rpId,
      createdAt: this.now(),
    }
  }

  async setInferredTransports(
    credentialId: string,
    transports: readonly string[] | undefined,
    stillOwns?: () => boolean,
  ): Promise<void> {
    await editEntry(
      this.db,
      this.rpId,
      credentialId,
      ({ inferredTransports, ...entry }) => {
        if (transports)
          return (
            !entry.transports && !inferredTransports && { ...entry, inferredTransports: transports }
          )
        return !!inferredTransports && entry
      },
      stillOwns,
    )
  }

  async setAnswered(
    credentialId: string,
    where: PasskeyAnswer,
    stillOwns?: () => boolean,
  ): Promise<void> {
    await editEntry(
      this.db,
      this.rpId,
      credentialId,
      (entry) => entry.answered !== where && { ...entry, answered: where },
      stillOwns,
    )
  }

  async setBackupEligible(
    credentialId: string,
    backupEligible: boolean,
    stillOwns?: () => boolean,
  ): Promise<void> {
    await editEntry(
      this.db,
      this.rpId,
      credentialId,
      (entry) => entry.backupEligible === undefined && { ...entry, backupEligible },
      stillOwns,
    )
  }

  async setUsed(credentialId: string): Promise<void> {
    await editEntry(this.db, this.rpId, credentialId, (entry) => ({ ...entry, usedAt: this.now() }))
  }

  async setFeePayer(credentialId: string, fpc: string, payer: FeePayerEntry): Promise<void> {
    await editEntry(this.db, this.rpId, credentialId, (entry) => ({
      ...entry,
      feePayer: withFeePayer(entry, fpc, payer),
    }))
  }

  async get(credentialId: string): Promise<StoredRecoveryMetadata | undefined> {
    const entry = (await this.load()).entries[credentialId]
    return entry?.rpId === this.rpId ? entry : undefined
  }

  async getRootRecord(l2Address: string): Promise<StoredRecoveryMetadata | undefined> {
    const wanted = l2Address.toLowerCase()
    return Object.values((await this.load()).entries)
      .filter(
        (entry) =>
          entry?.rpId === this.rpId && entry.isMskRoot && entry.l2Address.toLowerCase() === wanted,
      )
      .sort((a, b) => b.createdAt - a.createdAt)[0]
  }

  async getOpeningRecord(l2Address?: string): Promise<RecoveryMetadata | undefined> {
    const wanted = l2Address?.toLowerCase()
    const entries = Object.values((await this.load()).entries)
      .filter((entry) => entry?.rpId === this.rpId && opensWallet(entry))
      .filter((entry) => wanted === undefined || entry.l2Address.toLowerCase() === wanted)
      .sort((a, b) => b.createdAt - a.createdAt)
    return entries[0]
  }

  async discardOtherRps(): Promise<void> {
    await editMap(this.db, (map) => {
      const entries = Object.entries(map.entries)
      const kept = entries.filter(([, entry]) => entry?.rpId === this.rpId)
      if (kept.length === entries.length) return false
      map.entries = Object.fromEntries(kept)
    })
  }

  async clear(): Promise<void> {
    await this.db.write(async (w) => w.remove(MAP_KEY))
  }
}
