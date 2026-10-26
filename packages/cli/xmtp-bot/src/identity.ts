import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { hkdf } from "@noble/hashes/hkdf"
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "@noble/hashes/utils"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { deriveXmtpSigner, deriveTaggingSecretKey, type XmtpSignerMaterial } from "@obsidion/sdk"
import type { Hex } from "viem"

const IDENTITY_FILE_VERSION = 1
const DB_KEY_INFO = "obsidion:xmtp:cli:dbkey:v1"

export interface PersistedIdentity {
  version: number
  tag: string
  network: string
  /** 32-byte hex with `0x` prefix */
  secret: Hex
  /** Aztec L2 address (hex). Optional — may be filled in later when wallet is bootstrapped. */
  l2Address?: string
  /** Compressed Grumpkin point (hex) */
  taggingPublicKey: string
  /** EIP-55 checksummed Ethereum address used as XMTP identifier */
  xmtpAddress: string
  createdAt: string
  lastRegistered?: string
}

export interface Identity {
  /** Path to the identity JSON file */
  identityFilePath: string
  /** Path to the XMTP encrypted SQLite file */
  dbPath: string
  /** Persisted fields (read from disk, may include l2Address and lastRegistered) */
  persisted: PersistedIdentity
  /** Aztec secret as Fr (re-derived from `persisted.secret` each load) */
  secretFr: Fr
  /** XMTP signer material (re-derived) */
  xmtpSigner: XmtpSignerMaterial
  /** dbEncryptionKey (re-derived via HKDF) */
  dbEncryptionKey: Uint8Array
}

export interface LoadOrCreateOptions {
  tag: string
  network: string
  fresh: boolean
  home: string
}

function paths(home: string, tag: string): { identityFilePath: string; dbPath: string } {
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(tag)) {
    throw new Error(`Invalid tag "${tag}" — must match [a-zA-Z0-9._-]{1,64}`)
  }
  return {
    identityFilePath: join(home, `${tag}.json`),
    dbPath: join(home, `${tag}.db3`),
  }
}

function ensureDir(home: string): void {
  if (!existsSync(home)) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
  }
}

function wipeFiles(dbPath: string, identityFilePath: string): void {
  for (const path of [identityFilePath, dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    if (existsSync(path)) rmSync(path, { force: true })
  }
}

function generateSecret(): Fr {
  return Fr.random()
}

function deriveDbEncryptionKey(secretBytes: Uint8Array): Uint8Array {
  return hkdf(sha256, secretBytes, undefined, DB_KEY_INFO, 32)
}

async function deriveTaggingPublicKeyHex(secretFr: Fr): Promise<string> {
  const tsk = deriveTaggingSecretKey(secretFr)
  const point = await Grumpkin.mul(Grumpkin.generator, tsk)
  return point.toString()
}

async function buildPersisted(args: {
  tag: string
  network: string
  secretFr: Fr
  xmtpAddress: string
  createdAt: string
}): Promise<PersistedIdentity> {
  const taggingPublicKey = await deriveTaggingPublicKeyHex(args.secretFr)
  return {
    version: IDENTITY_FILE_VERSION,
    tag: args.tag,
    network: args.network,
    secret: `0x${bytesToHex(args.secretFr.toBuffer())}` as Hex,
    taggingPublicKey,
    xmtpAddress: args.xmtpAddress,
    createdAt: args.createdAt,
  }
}

function readPersisted(identityFilePath: string): PersistedIdentity {
  const raw = readFileSync(identityFilePath, "utf8")
  const parsed = JSON.parse(raw) as Partial<PersistedIdentity>
  const required: (keyof PersistedIdentity)[] = [
    "version",
    "tag",
    "network",
    "secret",
    "taggingPublicKey",
    "xmtpAddress",
    "createdAt",
  ]
  for (const key of required) {
    if (parsed[key] === undefined) {
      throw new Error(`Identity file ${identityFilePath} missing required field: ${key}`)
    }
  }
  if (parsed.version !== IDENTITY_FILE_VERSION) {
    throw new Error(
      `Identity file ${identityFilePath} version mismatch: expected ${IDENTITY_FILE_VERSION}, got ${parsed.version}`,
    )
  }
  return parsed as PersistedIdentity
}

function writePersisted(identityFilePath: string, p: PersistedIdentity): void {
  writeFileSync(identityFilePath, JSON.stringify(p, null, 2) + "\n", { mode: 0o600 })
}

export async function loadOrCreateIdentity(opts: LoadOrCreateOptions): Promise<Identity> {
  ensureDir(opts.home)
  const { identityFilePath, dbPath } = paths(opts.home, opts.tag)

  if (opts.fresh) wipeFiles(dbPath, identityFilePath)

  let persisted: PersistedIdentity
  if (existsSync(identityFilePath)) {
    persisted = readPersisted(identityFilePath)
  } else {
    const secretFr = generateSecret()
    const xmtpSigner = deriveXmtpSigner(secretFr.toBigInt())
    persisted = await buildPersisted({
      tag: opts.tag,
      network: opts.network,
      secretFr,
      xmtpAddress: xmtpSigner.address,
      createdAt: new Date().toISOString(),
    })
    writePersisted(identityFilePath, persisted)
  }

  const secretFr = Fr.fromString(persisted.secret)
  const xmtpSigner = deriveXmtpSigner(secretFr.toBigInt())
  const dbEncryptionKey = deriveDbEncryptionKey(secretFr.toBuffer())
  const reDerivedTaggingPk = await deriveTaggingPublicKeyHex(secretFr)

  if (xmtpSigner.address !== persisted.xmtpAddress) {
    throw new Error(
      `Identity tamper detected for ${identityFilePath}: ` +
        `re-derived xmtpAddress ${xmtpSigner.address} does not match persisted ${persisted.xmtpAddress}`,
    )
  }
  if (reDerivedTaggingPk !== persisted.taggingPublicKey) {
    throw new Error(
      `Identity tamper detected for ${identityFilePath}: ` +
        `re-derived taggingPublicKey does not match persisted`,
    )
  }
  if (persisted.tag !== opts.tag) {
    throw new Error(
      `Identity at ${identityFilePath} is for tag "${persisted.tag}", not "${opts.tag}". ` +
        `Use --fresh to recreate, or change --tag.`,
    )
  }

  return { identityFilePath, dbPath, persisted, secretFr, xmtpSigner, dbEncryptionKey }
}

export async function loadExistingIdentity(
  opts: Omit<LoadOrCreateOptions, "fresh">,
): Promise<Identity> {
  ensureDir(opts.home)
  const { identityFilePath } = paths(opts.home, opts.tag)

  if (!existsSync(identityFilePath)) {
    throw new Error(
      `No existing identity for tag "${opts.tag}" at ${identityFilePath}. ` +
        `Run register first so the gateway and QR handshake use the same XMTP identity.`,
    )
  }

  return loadOrCreateIdentity({ ...opts, fresh: false })
}

export function updatePersistedIdentity(
  identity: Identity,
  patch: Partial<Pick<PersistedIdentity, "l2Address" | "lastRegistered">>,
): void {
  const updated: PersistedIdentity = { ...identity.persisted, ...patch }
  writePersisted(identity.identityFilePath, updated)
  identity.persisted = updated
}
