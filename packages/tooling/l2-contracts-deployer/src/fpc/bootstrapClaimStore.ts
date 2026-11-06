/**
 * Durable record of an in-flight PasswordFPC bootstrap bridge, keyed by the FPC's counterfactual
 * address and scoped to one network/registry-slot state directory.
 *
 * An L1→L2 message is claimed by its secret, and the portal manager returns that secret only after
 * the deposit mines. Two record shapes cover the window around that: a `Marker` written before the
 * L1 send (so a retry on the same state refuses instead of bridging again) and a `ClaimRecord`
 * written once the deposit mined (so a crash before the claim resumes it). A marker holds no
 * secret; a deposit that mined behind one is not recoverable from this file.
 *
 * Every record carries the chain incarnation it was made against. Reads validate the whole file
 * and fail closed: a file that cannot be read or does not match this shape is refused, never
 * treated as empty, because "no record" would bridge again and forget the secret this file holds.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

/** Identity of the chain a record was made against; every field a string. */
export interface ChainIdentity {
  l1ChainId: string
  l1GenesisHash: string
  rollupAddress: string
  portal: string
}

/** Written before the L1 deposit is broadcast; replaced by a `ClaimRecord` once it mines. */
export interface Marker {
  chain: ChainIdentity
  startedAt: string
}

/** Written once the deposit mined; everything the L2 claim needs, plus the hash to wait on. */
export interface ClaimRecord {
  chain: ChainIdentity
  claimAmount: string
  claimSecret: string
  messageLeafIndex: string
  messageHash: string
}

export type BootstrapRecord = Marker | ClaimRecord

export function isClaimRecord(record: BootstrapRecord): record is ClaimRecord {
  return "claimSecret" in record
}

export interface BootstrapClaimStore {
  load(address: string): Promise<BootstrapRecord | undefined>
  all(): Promise<Array<{ address: string; record: BootstrapRecord }>>
  stage(address: string, record: BootstrapRecord): Promise<void>
  clear(address: string): Promise<void>
}

/** Also named in `packages/tooling/deployctl/bash/contracts/run_contract_deployer.sh`, which round-trips it through S3. */
export const BOOTSTRAP_CLAIM_FILE = "passwordFpcBootstrap.json"

interface StoreFile {
  claims: Record<string, BootstrapRecord>
}

const HEX32 = /^0x[0-9a-fA-F]{64}$/
const HEX20 = /^0x[0-9a-fA-F]{40}$/
const DECIMAL = /^(0|[1-9][0-9]*)$/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function hasExactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const present = Object.keys(o).sort()
  return present.length === keys.length && keys.slice().sort().every((k, i) => k === present[i])
}

function validChain(v: unknown): v is ChainIdentity {
  return (
    isPlainObject(v) &&
    hasExactKeys(v, ["l1ChainId", "l1GenesisHash", "rollupAddress", "portal"]) &&
    typeof v.l1ChainId === "string" &&
    DECIMAL.test(v.l1ChainId) &&
    typeof v.l1GenesisHash === "string" &&
    HEX32.test(v.l1GenesisHash) &&
    typeof v.rollupAddress === "string" &&
    HEX20.test(v.rollupAddress) &&
    typeof v.portal === "string" &&
    HEX20.test(v.portal)
  )
}

function validRecord(v: unknown): v is BootstrapRecord {
  if (!isPlainObject(v) || !validChain(v.chain)) return false
  if (hasExactKeys(v, ["chain", "startedAt"])) {
    return typeof v.startedAt === "string" && !Number.isNaN(Date.parse(v.startedAt))
  }
  if (hasExactKeys(v, ["chain", "claimAmount", "claimSecret", "messageLeafIndex", "messageHash"])) {
    return (
      typeof v.claimAmount === "string" &&
      DECIMAL.test(v.claimAmount) &&
      v.claimAmount !== "0" &&
      typeof v.claimSecret === "string" &&
      HEX32.test(v.claimSecret) &&
      typeof v.messageLeafIndex === "string" &&
      DECIMAL.test(v.messageLeafIndex) &&
      typeof v.messageHash === "string" &&
      HEX32.test(v.messageHash)
    )
  }
  return false
}

/** The shape written by builds before records were keyed by address; migrated by hand. */
function looksLegacy(data: unknown): boolean {
  if (!isPlainObject(data) || !isPlainObject(data.claims)) return false
  return Object.entries(data.claims).some(
    ([k, v]) => k.includes(":") || (isPlainObject(v) && "claimSecretHash" in v),
  )
}

export function fileBootstrapClaimStore(stateDir: string): BootstrapClaimStore {
  const path = join(stateDir, BOOTSTRAP_CLAIM_FILE)

  const read = (): StoreFile => {
    let raw: string
    try {
      raw = readFileSync(path, "utf8")
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { claims: {} }
      throw new Error(`cannot read ${path} — refusing to treat it as empty`, { cause: err })
    }
    let data: unknown
    try {
      data = JSON.parse(raw)
    } catch (cause) {
      throw new Error(
        `${path} is present but unreadable — it may hold the secret for an unclaimed deposit. ` +
          `Recover or inspect it before re-running; do not delete it blindly.`,
        { cause },
      )
    }
    if (looksLegacy(data)) {
      throw new Error(
        `${path} was written by an earlier build (records keyed by fingerprint). Migrate it by ` +
          `hand: a record carrying messageHash is rewritten under its recipient address in the ` +
          `current shape; a partial one is resolved with that earlier build. Do not delete it.`,
      )
    }
    if (
      !isPlainObject(data) ||
      !hasExactKeys(data, ["claims"]) ||
      !isPlainObject(data.claims) ||
      !Object.entries(data.claims).every(([k, v]) => HEX32.test(k) && validRecord(v))
    ) {
      throw new Error(
        `${path} does not match the bootstrap record shape — refusing to treat it as empty. ` +
          `Inspect it before re-running; it may hold the secret for an unclaimed deposit.`,
      )
    }
    return data as unknown as StoreFile
  }

  // Written to a per-process sibling and renamed: a crash leaves the old file or the new one,
  // never a truncated one, and two writers cannot clobber each other's temp file.
  const write = (data: StoreFile) => {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    const fd = openSync(tmp, "w")
    try {
      writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(tmp, path)
    const dir = openSync(dirname(path), "r")
    try {
      fsyncSync(dir)
    } finally {
      closeSync(dir)
    }
  }

  return {
    load: async (address) => read().claims[address],
    all: async () => Object.entries(read().claims).map(([address, record]) => ({ address, record })),
    stage: async (address, record) => {
      const data = read()
      data.claims[address] = record
      write(data)
    },
    clear: async (address) => {
      const data = read()
      delete data.claims[address]
      write(data)
    },
  }
}
