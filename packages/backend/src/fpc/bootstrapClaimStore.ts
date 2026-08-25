/**
 * Durable record of an in-flight PasswordFPC bootstrap bridge, keyed by network and registry slot.
 *
 * An L1→L2 message is claimed by its secret, not by its recipient, and the secret exists only in
 * memory until something writes it down. A crash between the L1 deposit and the L2 claim would
 * therefore strand the bridged fee juice forever — the next run would bridge again with a new
 * secret and never be able to reach the first deposit. The window is minutes wide and widest on
 * the very first run against a new chain.
 *
 * Owned rather than folded into the deploy framework's state file: that file's schema permits only
 * its own claim fields and strips anything else on the next save.
 */
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"

/** Staged before the L1 deposit is broadcast; the message fields are added once it mines. */
export interface StagedClaim {
  claimSecret: string
  claimSecretHash: string
  recipient: string
  amount: string
  portal: string
  l1ChainId: number
  /** L1 tip when the record was staged; anchors log recovery so a fixed lookback cannot age out. */
  l1BlockAtStage?: string
  /** Recorded the moment the L1 deposit is broadcast, before it mines. Without it, a deposit still
   * pending at crash time looks absent and gets re-sent, producing a second unclaimable message. */
  depositTxHash?: string
  /** Incorporates the inbox index assigned at mining time, so it cannot be known in advance. */
  messageHash?: string
  messageLeafIndex?: string
}

interface StoreFile {
  /** Keyed by derivation fingerprint, so a record for a different FPC is never mistaken for ours. */
  claims: Record<string, StagedClaim>
}

export interface BootstrapClaimStore {
  load(fingerprint: string): Promise<StagedClaim | undefined>
  /** Records under OTHER fingerprints. A changed derivation must not silently orphan a deposit. */
  foreign(fingerprint: string): Promise<Array<{ fingerprint: string; claim: StagedClaim }>>
  stage(fingerprint: string, claim: StagedClaim): Promise<void>
  enrich(fingerprint: string, fields: Partial<StagedClaim>): Promise<void>
  clear(fingerprint: string): Promise<void>
  /** Serialises the bridge window: two concurrent deploys would otherwise strand one deposit. */
  withLock<T>(fn: () => Promise<T>): Promise<T>
}

const LOCK_STALE_MS = 30 * 60 * 1000

/**
 * File-backed store. One file per network/slot state directory, matching how the deploy framework
 * scopes its own state.
 */
/** Also named in `.github/scripts/contracts-deploy.sh`, which round-trips it through S3. */
export const BOOTSTRAP_CLAIM_FILE = "passwordFpcBootstrap.json"

export function fileBootstrapClaimStore(stateDir: string): BootstrapClaimStore {
  const path = join(stateDir, BOOTSTRAP_CLAIM_FILE)
  const lockPath = `${path}.lock`

  const read = (): StoreFile => {
    let raw: string
    try {
      raw = readFileSync(path, "utf8")
    } catch (err) {
      // ONLY a genuinely absent file means "nothing staged". A permissions or I/O error must not
      // be read as an empty store: the next write would rename a fresh file over a live secret.
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { claims: {} }
      throw new Error(`cannot read ${path} — refusing to treat it as empty`, { cause: err })
    }
    try {
      return JSON.parse(raw) as StoreFile
    } catch (cause) {
      // Fail CLOSED. Treating an unreadable file as "no claim" would generate a fresh secret and
      // bridge again, permanently forgetting whatever secret the damaged file held.
      throw new Error(
        `${path} is present but unreadable — it may hold the secret for an unclaimed deposit. ` +
          `Recover or inspect it before re-running; do not delete it blindly.`,
        { cause },
      )
    }
  }

  // Written to a sibling and renamed: rename is atomic within a filesystem, so a crash leaves
  // either the old file or the new one, never a truncated one.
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
    // The rename itself has to reach disk too, or a power loss can lose it despite the fsync above.
    const dir = openSync(dirname(path), "r")
    try {
      fsyncSync(dir)
    } finally {
      closeSync(dir)
    }
  }

  return {
    load: async (fingerprint) => read().claims[fingerprint],

    foreign: async (fingerprint) =>
      Object.entries(read().claims)
        .filter(([k]) => k !== fingerprint)
        .map(([k, claim]) => ({ fingerprint: k, claim })),

    stage: async (fingerprint, claim) => {
      const data = read()
      data.claims[fingerprint] = claim
      write(data)
    },

    enrich: async (fingerprint, fields) => {
      const data = read()
      const existing = data.claims[fingerprint]
      if (!existing) throw new Error(`no staged claim for ${fingerprint}`)
      data.claims[fingerprint] = { ...existing, ...fields }
      write(data)
    },

    clear: async (fingerprint) => {
      const data = read()
      delete data.claims[fingerprint]
      write(data)
    },

    withLock: async (fn) => {
      mkdirSync(dirname(lockPath), { recursive: true })
      // The token goes in with the create, in one call: a lock created empty and filled afterwards
      // has a window where another process reads it as unparseable.
      const token = `${process.pid}:${randomUUID()}`
      const claim = () => writeFileSync(lockPath, JSON.stringify({ at: Date.now(), token }), { flag: "wx" })
      const ownerToken = (): string | undefined => {
        try {
          return JSON.parse(readFileSync(lockPath, "utf8")).token as string
        } catch {
          return undefined
        }
      }

      try {
        claim()
      } catch {
        let age: number | undefined
        try {
          age = Date.now() - Number(JSON.parse(readFileSync(lockPath, "utf8")).at)
        } catch {
          age = undefined
        }
        // Unreadable means mid-write by a live process, NOT stale. Only a lock whose timestamp we
        // can read AND which is older than any plausible bridge may be broken.
        if (age === undefined || Number.isNaN(age) || age < LOCK_STALE_MS) {
          throw new Error(
            `another PasswordFPC bootstrap holds ${lockPath} — wait for it, or remove the file if that run is gone`,
          )
        }
        rmSync(lockPath, { force: true })
        claim()
      }

      try {
        return await fn()
      } finally {
        // Only remove the lock if it is still OURS. A run that overran the staleness window may
        // have had its lock broken and replaced; deleting that would admit a third process.
        if (ownerToken() === token) rmSync(lockPath, { force: true })
      }
    },
  }
}
