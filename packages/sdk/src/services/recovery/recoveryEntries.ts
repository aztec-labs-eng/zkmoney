import { Buffer } from "buffer"
import { gcm } from "@noble/ciphers/aes"
import { hkdf } from "@noble/hashes/hkdf"
import { hmac } from "@noble/hashes/hmac"
import { sha256 } from "@noble/hashes/sha2"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import type { AuthKeyEntry } from "@obsidion/l1-contracts/account.js"
import { type Address, type Hex, bytesToHex, concat, getAddress, hexToBytes } from "viem"
import type { NoticeboardPost } from "../noticeboard/noticeboard.js"

export enum RecoveryEntryKind {
  AccountRecord = 1,
  BackupPointer = 2,
  CredentialList = 3,
}

const TAG_SEPARATOR: Record<RecoveryEntryKind, number> = {
  [RecoveryEntryKind.AccountRecord]: 0x52434152,
  [RecoveryEntryKind.BackupPointer]: 0x52434250,
  [RecoveryEntryKind.CredentialList]: 0x5243434c,
}
const KEY_INFO = new TextEncoder().encode("zk.money recovery entry")

export const RECOVERY_ENTRY_VERSION = 1

export const RECOVERY_LOG_FIELDS = 15
const CHUNK_BYTES = 31
const LOG_BYTES = RECOVERY_LOG_FIELDS * CHUNK_BYTES
const NONCE_BYTES = 12
const GCM_TAG_BYTES = 16
const PLAIN_BYTES = LOG_BYTES - NONCE_BYTES - GCM_TAG_BYTES
const HEADER_BYTES = 3
export const MAX_RECOVERY_DATA_BYTES = PLAIN_BYTES - HEADER_BYTES

const SNAPSHOT_ID_BYTES = 8
const CHUNK_HEADER_BYTES = SNAPSHOT_ID_BYTES + 2
const RECORD_PART_BYTES = MAX_RECOVERY_DATA_BYTES - CHUNK_HEADER_BYTES
export const MAX_RECORD_CHUNKS = 8

const ENVELOPE_BYTES = 62

export type RecoveryEntry = NoticeboardPost

export function recoveryEntryToHex(entry: RecoveryEntry): Hex {
  return concat([entry.tag, ...entry.payload].map((field) => field.toString()))
}

export function recoveryEntryFromHex(hex: Hex): RecoveryEntry {
  const bytes = exact(hex, 32 * (1 + RECOVERY_LOG_FIELDS))
  const [tag, ...payload] = Array.from({ length: 1 + RECOVERY_LOG_FIELDS }, (_, i) =>
    Fr.fromBuffer(Buffer.from(bytes.subarray(i * 32, (i + 1) * 32))),
  )
  return { tag: tag!, payload }
}

export interface RecoveryKey {
  kind: RecoveryEntryKind
  tag: Fr
  cipherKey: Uint8Array
  nonceKey: Uint8Array
}

export interface AccountRecord {
  sequence: bigint
  rollupVersion: bigint
  factory: Address
  tag: string
  fee: bigint
  salt?: Hex
  keys: RecordedKey[]
  terms?: RecordedTerms
}

export interface RecordedTerms {
  deadline: number
  signed?: { minDeposit: bigint; reduced: boolean }
  paylink?: { id: string; deposit: boolean }
}

export type RecordedKey = AuthKeyEntry & { facts?: PasskeyFacts }

export interface PasskeyFacts {
  aaguid?: string
  securityKey: boolean
  backupEligible?: boolean
}

const KEY_FACTS = 0x8000
const FACT_SECURITY_KEY = 1
const FACT_BACKUP_KNOWN = 2
const FACT_BACKUP_ELIGIBLE = 4
const FACT_AAGUID = 8
const FACT_AAGUID_ZERO = 16
const AAGUID_BYTES = 16

const TERMS_SIGNED = 1
const TERMS_REDUCED = 2
const TERMS_PAYLINK = 4
const TERMS_LINK_DEPOSIT = 8

export interface BackupPointer {
  account: Address
  envelope: Hex
  key: AuthKeyEntry["key"]
}

export async function recoveryKey(
  kind: RecoveryEntryKind,
  secret: Uint8Array,
): Promise<RecoveryKey> {
  const okm = hkdf(sha256, secret, undefined, Uint8Array.from([...KEY_INFO, kind]), 96)
  const tag = await poseidon2HashWithSeparator(
    [Fr.fromBufferReduce(Buffer.from(okm.subarray(0, 32)))],
    TAG_SEPARATOR[kind],
  )
  return { kind, tag, cipherKey: okm.slice(32, 64), nonceKey: okm.slice(64) }
}

function seal(key: RecoveryKey, data: Uint8Array): RecoveryEntry {
  if (data.length > MAX_RECOVERY_DATA_BYTES) {
    throw new Error(`a recovery entry holds at most ${MAX_RECOVERY_DATA_BYTES} bytes`)
  }
  const plain = new Uint8Array(PLAIN_BYTES)
  plain[0] = RECOVERY_ENTRY_VERSION
  new DataView(plain.buffer).setUint16(1, data.length)
  plain.set(data, HEADER_BYTES)
  const nonce = hmac(sha256, key.nonceKey, plain).subarray(0, NONCE_BYTES)
  const sealed = gcm(key.cipherKey, nonce, Uint8Array.of(key.kind)).encrypt(plain)
  const log = Buffer.concat([nonce, sealed])
  return {
    tag: key.tag,
    payload: Array.from({ length: RECOVERY_LOG_FIELDS }, (_, i) =>
      Fr.fromBuffer(
        Buffer.concat([Buffer.alloc(1), log.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)]),
      ),
    ),
  }
}

export function openRecoveryPayload(key: RecoveryKey, fields: Fr[]): Uint8Array | undefined {
  if (fields.length < RECOVERY_LOG_FIELDS) return undefined
  const chunks = fields.slice(0, RECOVERY_LOG_FIELDS).map((field) => field.toBuffer())
  if (chunks.some((chunk) => chunk[0] !== 0)) return undefined
  const log = Buffer.concat(chunks.map((chunk) => chunk.subarray(1)))
  let plain: Uint8Array
  try {
    plain = gcm(key.cipherKey, log.subarray(0, NONCE_BYTES), Uint8Array.of(key.kind)).decrypt(
      log.subarray(NONCE_BYTES),
    )
  } catch {
    return undefined
  }
  if (plain[0] !== RECOVERY_ENTRY_VERSION) return undefined
  const length = new DataView(plain.buffer, plain.byteOffset).getUint16(1)
  if (length > MAX_RECOVERY_DATA_BYTES) return undefined
  return plain.slice(HEADER_BYTES, HEADER_BYTES + length)
}

function exact(value: Hex, length: number): Uint8Array {
  const out = hexToBytes(value)
  if (out.length !== length) throw new Error(`recovery entry: expected ${length} bytes`)
  return out
}

class Writer {
  private readonly parts: Uint8Array[] = []
  bytes(value: Uint8Array): this {
    this.parts.push(value)
    return this
  }
  u8(value: number): this {
    return this.bytes(Uint8Array.of(value))
  }
  u16(value: number): this {
    return this.bytes(Uint8Array.of(value >> 8, value & 0xff))
  }
  short(value: Uint8Array): this {
    if (value.length > 0xff) throw new Error("recovery entry: field longer than 255 bytes")
    return this.u8(value.length).bytes(value)
  }
  uint(value: bigint): this {
    if (value < 0n) throw new Error("recovery entry: negative integer")
    const hex = value === 0n ? "" : value.toString(16)
    return this.short(hexToBytes(`0x${hex.length % 2 ? "0" : ""}${hex}`))
  }
  done(): Uint8Array {
    return Uint8Array.from(this.parts.flatMap((part) => [...part]))
  }
}

class Reader {
  private offset = 0
  constructor(private readonly data: Uint8Array) {}
  bytes(length: number): Uint8Array {
    if (this.offset + length > this.data.length) throw new RangeError("recovery entry: short read")
    const out = this.data.slice(this.offset, this.offset + length)
    this.offset += length
    return out
  }
  u8(): number {
    return this.bytes(1)[0]!
  }
  u16(): number {
    const [hi, lo] = this.bytes(2)
    return (hi! << 8) | lo!
  }
  short(): Uint8Array {
    return this.bytes(this.u8())
  }
  uint(): bigint {
    const bytes = this.short()
    return bytes.length === 0 ? 0n : BigInt(bytesToHex(bytes))
  }
  atEnd(): boolean {
    return this.offset === this.data.length
  }
  end(): void {
    if (!this.atEnd()) throw new RangeError("recovery entry: trailing bytes")
  }
}

function decode<T>(data: Uint8Array, read: (reader: Reader) => T): T | undefined {
  try {
    const reader = new Reader(data)
    const value = read(reader)
    reader.end()
    return value
  } catch (err) {
    if (err instanceof RangeError || err instanceof TypeError) return undefined
    throw err
  }
}

export function encodeAccountRecord(record: AccountRecord): Uint8Array {
  const writer = new Writer()
    .uint(record.sequence)
    .uint(record.rollupVersion)
    .bytes(exact(record.factory, 20))
    .short(new TextEncoder().encode(record.tag))
    .uint(record.fee)
  if (record.salt) writer.u8(1).bytes(exact(record.salt, 32))
  else writer.u8(0)
  writer.u8(record.keys.length)
  for (const entry of record.keys) {
    const metadata = hexToBytes(entry.metadata)
    if (metadata.length >= KEY_FACTS) throw new Error("recovery entry: key metadata too long")
    writer
      .bytes(exact(entry.key.qx, 32))
      .bytes(exact(entry.key.qy, 32))
      .u16(metadata.length | (entry.facts ? KEY_FACTS : 0))
      .bytes(metadata)
    if (entry.facts) writeFacts(writer, entry.facts)
  }
  if (!record.terms) return writer.done()
  const { deadline, signed, paylink } = record.terms
  writer
    .u8(
      (signed ? TERMS_SIGNED : 0) |
        (signed?.reduced ? TERMS_REDUCED : 0) |
        (paylink ? TERMS_PAYLINK : 0) |
        (paylink?.deposit ? TERMS_LINK_DEPOSIT : 0),
    )
    .uint(BigInt(deadline))
  if (signed) writer.uint(signed.minDeposit)
  if (paylink) writer.short(new TextEncoder().encode(paylink.id))
  return writer.done()
}

function writeFacts(writer: Writer, { aaguid, securityKey, backupEligible }: PasskeyFacts): void {
  const id =
    aaguid === undefined ? undefined : exact(`0x${aaguid.replaceAll("-", "")}`, AAGUID_BYTES)
  const zero = id?.every((byte) => byte === 0) === true
  writer.u8(
    (securityKey ? FACT_SECURITY_KEY : 0) |
      (backupEligible === undefined ? 0 : FACT_BACKUP_KNOWN) |
      (backupEligible ? FACT_BACKUP_ELIGIBLE : 0) |
      (id && !zero ? FACT_AAGUID : 0) |
      (zero ? FACT_AAGUID_ZERO : 0),
  )
  if (id && !zero) writer.bytes(id)
}

function readFacts(reader: Reader): PasskeyFacts {
  const flags = reader.u8()
  if (
    flags >= FACT_AAGUID_ZERO * 2 ||
    ((flags & FACT_BACKUP_ELIGIBLE) !== 0 && (flags & FACT_BACKUP_KNOWN) === 0) ||
    ((flags & FACT_AAGUID) !== 0 && (flags & FACT_AAGUID_ZERO) !== 0)
  ) {
    throw new RangeError("recovery entry: bad key facts flags")
  }
  const id =
    (flags & FACT_AAGUID) !== 0
      ? reader.bytes(AAGUID_BYTES)
      : (flags & FACT_AAGUID_ZERO) !== 0
      ? new Uint8Array(AAGUID_BYTES)
      : undefined
  const hex = id && bytesToHex(id).slice(2)
  return {
    ...(hex && {
      aaguid: [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20),
      ].join("-"),
    }),
    securityKey: (flags & FACT_SECURITY_KEY) !== 0,
    ...((flags & FACT_BACKUP_KNOWN) !== 0 && {
      backupEligible: (flags & FACT_BACKUP_ELIGIBLE) !== 0,
    }),
  }
}

function readTerms(reader: Reader): RecordedTerms {
  const flags = reader.u8()
  const signed = (flags & TERMS_SIGNED) !== 0
  const paylink = (flags & TERMS_PAYLINK) !== 0
  if (
    flags >= TERMS_LINK_DEPOSIT * 2 ||
    (!signed && (flags & TERMS_REDUCED) !== 0) ||
    (!paylink && (flags & TERMS_LINK_DEPOSIT) !== 0)
  ) {
    throw new RangeError("recovery entry: bad terms flags")
  }
  const deadline = reader.uint()
  if (deadline > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError("recovery entry: bad deadline")
  return {
    deadline: Number(deadline),
    ...(signed && {
      signed: { minDeposit: reader.uint(), reduced: (flags & TERMS_REDUCED) !== 0 },
    }),
    ...(paylink && {
      paylink: {
        id: new TextDecoder("utf-8", { fatal: true }).decode(reader.short()),
        deposit: (flags & TERMS_LINK_DEPOSIT) !== 0,
      },
    }),
  }
}

export function decodeAccountRecord(data: Uint8Array): AccountRecord | undefined {
  return decode(data, (reader) => {
    const sequence = reader.uint()
    const rollupVersion = reader.uint()
    const factory = getAddress(bytesToHex(reader.bytes(20)))
    const tag = new TextDecoder("utf-8", { fatal: true }).decode(reader.short())
    const fee = reader.uint()
    const salt = reader.u8() === 1 ? bytesToHex(reader.bytes(32)) : undefined
    const keys = Array.from({ length: reader.u8() }, (): RecordedKey => {
      const qx = bytesToHex(reader.bytes(32))
      const qy = bytesToHex(reader.bytes(32))
      const length = reader.u16()
      const metadata = bytesToHex(reader.bytes(length & ~KEY_FACTS))
      const facts = length & KEY_FACTS ? readFacts(reader) : undefined
      return { key: { qx, qy }, metadata, ...(facts && { facts }) }
    })
    const terms = reader.atEnd() ? undefined : readTerms(reader)
    return {
      sequence,
      rollupVersion,
      factory,
      tag,
      fee,
      ...(salt ? { salt } : {}),
      keys,
      ...(terms ? { terms } : {}),
    }
  })
}

export async function accountRecordEntries(
  masterSecret: Uint8Array,
  record: AccountRecord,
): Promise<RecoveryEntry[]> {
  const key = await recoveryKey(RecoveryEntryKind.AccountRecord, masterSecret)
  const body = encodeAccountRecord(record)
  const count = Math.ceil(body.length / RECORD_PART_BYTES)
  if (count > MAX_RECORD_CHUNKS) {
    throw new Error(`an account record spans at most ${MAX_RECORD_CHUNKS} logs`)
  }
  const snapshot = sha256(body).subarray(0, SNAPSHOT_ID_BYTES)
  return Array.from({ length: count }, (_, index) =>
    seal(
      key,
      new Writer()
        .bytes(snapshot)
        .u8(index)
        .u8(count)
        .bytes(body.subarray(index * RECORD_PART_BYTES, (index + 1) * RECORD_PART_BYTES))
        .done(),
    ),
  )
}

export interface RecordChunk {
  snapshot: Hex
  index: number
  count: number
  part: Uint8Array
}

export function decodeRecordChunk(data: Uint8Array): RecordChunk | undefined {
  return decode(data, (reader) => {
    const snapshot = bytesToHex(reader.bytes(SNAPSHOT_ID_BYTES))
    const index = reader.u8()
    const count = reader.u8()
    if (count === 0 || count > MAX_RECORD_CHUNKS || index >= count) {
      throw new RangeError("recovery entry: bad chunk header")
    }
    return { snapshot, index, count, part: reader.bytes(data.length - CHUNK_HEADER_BYTES) }
  })
}

export function assembleAccountRecords(chunks: readonly RecordChunk[]): AccountRecord[] {
  const bySnapshot = new Map<Hex, Map<number, RecordChunk>>()
  const complete: AccountRecord[] = []
  for (const chunk of chunks) {
    const parts = bySnapshot.get(chunk.snapshot) ?? new Map<number, RecordChunk>()
    bySnapshot.set(chunk.snapshot, parts)
    const first = parts.values().next().value
    if ((first && first.count !== chunk.count) || parts.has(chunk.index)) continue
    parts.set(chunk.index, chunk)
    if (parts.size !== chunk.count) continue
    const body = Uint8Array.from(
      Array.from({ length: chunk.count }, (_, i) => [...parts.get(i)!.part]).flat(),
    )
    const record = decodeAccountRecord(body)
    if (record) complete.push(record)
  }
  return complete
}

export async function backupPointerEntry(
  secret: Uint8Array,
  pointer: BackupPointer,
): Promise<RecoveryEntry> {
  const key = await recoveryKey(RecoveryEntryKind.BackupPointer, secret)
  return seal(
    key,
    new Writer()
      .bytes(exact(pointer.account, 20))
      .bytes(exact(pointer.envelope, ENVELOPE_BYTES))
      .bytes(exact(pointer.key.qx, 32))
      .bytes(exact(pointer.key.qy, 32))
      .done(),
  )
}

export function decodeBackupPointer(data: Uint8Array): BackupPointer | undefined {
  return decode(data, (reader) => ({
    account: getAddress(bytesToHex(reader.bytes(20))),
    envelope: bytesToHex(reader.bytes(ENVELOPE_BYTES)),
    key: { qx: bytesToHex(reader.bytes(32)), qy: bytesToHex(reader.bytes(32)) },
  }))
}

export async function credentialListEntries(
  nameHash: Hex,
  credentialIds: readonly Hex[],
): Promise<RecoveryEntry[]> {
  const key = await recoveryKey(RecoveryEntryKind.CredentialList, hexToBytes(nameHash))
  const ids = credentialIds.map((id) => hexToBytes(id))
  const fits = (id: Uint8Array) => 1 + 2 + id.length <= MAX_RECOVERY_DATA_BYTES
  const logs: { ids: Uint8Array[]; parts: CredentialIdPart[]; used: number }[] = []
  const room = (needed: number) => {
    const last = logs.at(-1)
    if (last && last.used + needed <= MAX_RECOVERY_DATA_BYTES) return last
    logs.push({ ids: [], parts: [], used: 1 })
    return logs.at(-1)!
  }
  for (const id of ids.filter(fits)) {
    const log = room(2 + id.length)
    log.ids.push(id)
    log.used += 2 + id.length
  }
  for (const id of ids.filter((id) => !fits(id))) {
    const digest = sha256(id).subarray(0, ID_DIGEST_BYTES)
    const parts: CredentialIdPart[] = []
    for (let offset = 0; offset < id.length; ) {
      const log = room(ID_PART_HEADER_BYTES + 1)
      const bytes = id.subarray(
        offset,
        offset + MAX_RECOVERY_DATA_BYTES - log.used - ID_PART_HEADER_BYTES,
      )
      const part = { digest, index: parts.length, count: 0, bytes }
      parts.push(part)
      log.parts.push(part)
      log.used += ID_PART_HEADER_BYTES + bytes.length
      offset += bytes.length
    }
    for (const part of parts) part.count = parts.length
  }
  return logs.map((log) => {
    const writer = new Writer().u8(log.ids.length)
    for (const id of log.ids) writer.u16(id.length).bytes(id)
    for (const part of log.parts) {
      writer
        .bytes(part.digest)
        .u8(part.index)
        .u8(part.count)
        .u16(part.bytes.length)
        .bytes(part.bytes)
    }
    return seal(key, writer.done())
  })
}

const ID_DIGEST_BYTES = 8
const ID_PART_HEADER_BYTES = ID_DIGEST_BYTES + 4

interface CredentialIdPart {
  digest: Uint8Array
  index: number
  count: number
  bytes: Uint8Array
}

function readCredentialList(data: Uint8Array) {
  return decode(data, (reader) => {
    const ids = Array.from({ length: reader.u8() }, () => bytesToHex(reader.bytes(reader.u16())))
    const parts: CredentialIdPart[] = []
    while (!reader.atEnd()) {
      const digest = reader.bytes(ID_DIGEST_BYTES)
      const index = reader.u8()
      const count = reader.u8()
      if (index >= count) throw new RangeError("recovery entry: bad id part header")
      parts.push({ digest, index, count, bytes: reader.bytes(reader.u16()) })
    }
    return { ids, parts }
  })
}

export function decodeCredentialList(data: Uint8Array): Hex[] | undefined {
  return readCredentialList(data)?.ids
}

export function credentialListIds(logs: readonly Uint8Array[]): Hex[] {
  const ids: Hex[] = []
  const byDigest = new Map<Hex, Map<number, CredentialIdPart>>()
  for (const log of logs) {
    const list = readCredentialList(log)
    if (!list) continue
    ids.push(...list.ids)
    for (const part of list.parts) {
      const digest = bytesToHex(part.digest)
      const parts = byDigest.get(digest) ?? new Map<number, CredentialIdPart>()
      byDigest.set(digest, parts)
      const first = parts.values().next().value
      if ((first && first.count !== part.count) || parts.has(part.index)) continue
      parts.set(part.index, part)
      if (parts.size !== part.count) continue
      const id = Uint8Array.from(
        Array.from({ length: part.count }, (_, i) => [...parts.get(i)!.bytes]).flat(),
      )
      if (bytesToHex(sha256(id).subarray(0, ID_DIGEST_BYTES)) === digest) ids.push(bytesToHex(id))
    }
  }
  return ids
}
