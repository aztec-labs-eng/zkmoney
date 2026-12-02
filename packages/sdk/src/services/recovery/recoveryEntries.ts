// A wallet's recovery entries: what a cleared browser needs to get back into an account before L1
// holds it, as fixed-length encrypted posts on the Noticeboard. Each kind is filed
// under a tag derived from one secret, and encrypted under a key derived from the same secret:
//
// - the account record, from the master secret: what L1 will hold after the sweep, plus what
//   rebuilds the pending deposit address. A full snapshot per write; the newest one wins.
// - a backup pointer, from a backup passkey's PRF output: the backup's envelope, so the backup alone
//   reaches the master secret.
// - the credential list, from the tag's name hash: the credential ids of passkeys no authenticator
//   lists. Anyone who knows the tag can read it, and write to it.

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

// Frozen 4-byte ASCII separators ("RCAR" / "RCBP" / "RCCL"). Changing one strands every entry
// written under it.
const TAG_SEPARATOR: Record<RecoveryEntryKind, number> = {
  [RecoveryEntryKind.AccountRecord]: 0x52434152,
  [RecoveryEntryKind.BackupPointer]: 0x52434250,
  [RecoveryEntryKind.CredentialList]: 0x5243434c,
}
const KEY_INFO = new TextEncoder().encode("zk.money recovery entry")

/** The first plaintext byte of every entry. Bump to change any layout below. */
export const RECOVERY_ENTRY_VERSION = 1

// A log is PRIVATE_LOG_CIPHERTEXT_LEN fields of 31 bytes: nonce ‖ AES-256-GCM(plaintext) ‖ GCM tag,
// with plaintext = version ‖ length ‖ data ‖ zero padding.
export const RECOVERY_LOG_FIELDS = 15
const CHUNK_BYTES = 31
const LOG_BYTES = RECOVERY_LOG_FIELDS * CHUNK_BYTES
const NONCE_BYTES = 12
const GCM_TAG_BYTES = 16
const PLAIN_BYTES = LOG_BYTES - NONCE_BYTES - GCM_TAG_BYTES
const HEADER_BYTES = 3
export const MAX_RECOVERY_DATA_BYTES = PLAIN_BYTES - HEADER_BYTES

// An account record spans up to MAX_RECORD_CHUNKS logs: snapshot id ‖ index ‖ count ‖ part.
const SNAPSHOT_ID_BYTES = 8
const CHUNK_HEADER_BYTES = SNAPSHOT_ID_BYTES + 2
const RECORD_PART_BYTES = MAX_RECOVERY_DATA_BYTES - CHUNK_HEADER_BYTES
export const MAX_RECORD_CHUNKS = 8

const ENVELOPE_BYTES = 62

/** One entry, posted as one log. */
export type RecoveryEntry = NoticeboardPost

/** An entry's tag, then each payload field, as 32-byte words: how it is kept until a transaction writes it. */
export function recoveryEntryToHex(entry: RecoveryEntry): Hex {
  return concat([entry.tag, ...entry.payload].map((field) => field.toString()))
}

/** The entry {@link recoveryEntryToHex} wrote. */
export function recoveryEntryFromHex(hex: Hex): RecoveryEntry {
  const bytes = exact(hex, 32 * (1 + RECOVERY_LOG_FIELDS))
  const [tag, ...payload] = Array.from({ length: 1 + RECOVERY_LOG_FIELDS }, (_, i) =>
    Fr.fromBuffer(Buffer.from(bytes.subarray(i * 32, (i + 1) * 32))),
  )
  return { tag: tag!, payload }
}

/** The tag an entry kind is filed under for one secret, and the key its logs are sealed with. */
export interface RecoveryKey {
  kind: RecoveryEntryKind
  tag: Fr
  cipherKey: Uint8Array
  /** Derives each log's nonce from its plaintext, so the same data always seals to the same log. */
  nonceKey: Uint8Array
}

/**
 * What L1 will hold for the account once its registration is swept, and what rebuilds the deposit
 * address that sweep pays from.
 */
export interface AccountRecord {
  /** Orders snapshots: the highest one that decrypts whole wins. */
  sequence: bigint
  rollupVersion: bigint
  /** The account factory, which names the generation the account was made under. */
  factory: Address
  /** Bare tag. */
  tag: string
  /** The registration fee the pending deposit address commits to, base units. */
  fee: bigint
  /** The shared secret salt the pending deposit address was derived under. */
  salt?: Hex
  /** Every passkey as L1 will hold it, its key and its metadata, with where it lives. */
  keys: RecordedKey[]
  /** The terms the pending registration was signed on, which a restored sign-up quotes. A rotation
   *  writes none, and a record written before terms holds none. */
  terms?: RecordedTerms
}

/** A registration's terms, as far as the record's fee and the deployment do not give them back. */
export interface RecordedTerms {
  /** End of the claim server's hold on the tag, unix seconds; 0 when unknown. */
  deadline: number
  /** The signed schedule, whose fee is the record's `fee`: its floor, and whether it is the reduced
   *  one. Absent when the deployment's schedule priced the fee. */
  signed?: { minDeposit: bigint; reduced: boolean }
  /** The link that funds the deposit, by its identity: its ticket bought the terms, or, with
   *  `deposit`, it pays the quoted deposit. */
  paylink?: { id: string; deposit: boolean }
}

/** A passkey of the record, with where it lives when the writer's device recorded it. */
export type RecordedKey = AuthKeyEntry & { facts?: PasskeyFacts }

/** Where a passkey lives, as its creation reported it: what a restored device names it by. */
export interface PasskeyFacts {
  /** The authenticator's AAGUID, a lowercase hyphenated UUID, all zeros where it named none. Absent
   *  where the creation reported no attested data. */
  aaguid?: string
  /** The creation was judged a security key. */
  securityKey: boolean
  /** The authenticator's backup-eligible flag: false means the passkey lives on one device. Absent
   *  where it is unknown. */
  backupEligible?: boolean
}

// A key's facts follow its metadata when the top bit of its metadata length is set: flags naming
// what they carry, then the AAGUID when it is not all zeros.
const KEY_FACTS = 0x8000
const FACT_SECURITY_KEY = 1
const FACT_BACKUP_KNOWN = 2
const FACT_BACKUP_ELIGIBLE = 4
const FACT_AAGUID = 8
const FACT_AAGUID_ZERO = 16
const AAGUID_BYTES = 16

// The terms follow the keys when a record holds them: flags naming the parts that follow, the
// deadline, the signed floor, then the link's identity.
const TERMS_SIGNED = 1
const TERMS_REDUCED = 2
const TERMS_PAYLINK = 4
const TERMS_LINK_DEPOSIT = 8

/** A backup passkey's way to the master secret before L1 holds its envelope. */
export interface BackupPointer {
  /** The L1 account the envelope is sealed for. */
  account: Address
  envelope: Hex
  /** The backup passkey's public key, which settles a sign-in's key without a second prompt. */
  key: AuthKeyEntry["key"]
}

/**
 * The tag and key of one entry kind under `secret`: the master secret for the account record, a
 * backup passkey's PRF output for its pointer, the tag's name hash for the credential list.
 */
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

/** The data a log payload holds, or undefined unless it was sealed under `key`. */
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
    // Another key's log, or junk: GCM refuses it.
    return undefined
  }
  if (plain[0] !== RECOVERY_ENTRY_VERSION) return undefined
  const length = new DataView(plain.buffer, plain.byteOffset).getUint16(1)
  if (length > MAX_RECOVERY_DATA_BYTES) return undefined
  return plain.slice(HEADER_BYTES, HEADER_BYTES + length)
}

/** `value`'s bytes, refused unless there are exactly `length` of them. */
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
  /** A length byte, then the bytes. */
  short(value: Uint8Array): this {
    if (value.length > 0xff) throw new Error("recovery entry: field longer than 255 bytes")
    return this.u8(value.length).bytes(value)
  }
  /** A length-prefixed big-endian unsigned integer. */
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

/** `data` parsed by `read`, or undefined when it is malformed. */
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

/** The account record's logs: one snapshot, split into chunks that share an id taken from its body. */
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

/** One opened chunk of an account record. */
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

/**
 * The snapshots whose every chunk is present, decoded, in the order their last chunk appears in
 * `chunks`. A repeated chunk keeps its first copy, and a chunk naming another count is dropped.
 */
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

/**
 * The pointer's log, sealed under `secret`: the backup passkey's PRF output reduced into the field,
 * the value a sign-in with that passkey derives as a master key candidate.
 */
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

/**
 * The credential list's logs for `credentialIds` (raw bytes), packed into as few as hold them. A log
 * is a count ‖ that many ids, each a u16 length ‖ its bytes, then the parts of ids too long for one
 * log, each an id digest ‖ index ‖ count ‖ u16 length ‖ its bytes, to the log's end.
 */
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

// A part of an id too long for one log, filed under the first bytes of the id's SHA-256.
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

/** The ids one credential-list log holds whole. */
export function decodeCredentialList(data: Uint8Array): Hex[] | undefined {
  return readCredentialList(data)?.ids
}

/**
 * The credential ids the credential-list logs `logs` name, in the order they complete: a whole id
 * where its log appears, a split one where its last part does. A part repeated at its index keeps
 * its first copy, and a joined id whose digest does not match is dropped.
 */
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
