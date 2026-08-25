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
import { mkdirSync, readFileSync, writeFileSync, rmSync, openSync, closeSync } from "node:fs"
import { dirname, join } from "node:path"

/** Staged before the L1 deposit is broadcast; the message fields are added once it mines. */
export interface StagedClaim {
  claimSecret: string
  claimSecretHash: string
  recipient: string
  amount: string
  portal: string
  l1ChainId: number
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
export function fileBootstrapClaimStore(stateDir: string): BootstrapClaimStore {
  const path = join(stateDir, "passwordFpcBootstrap.json")
  const lockPath = `${path}.lock`

  const read = (): StoreFile => {
    try {
      return JSON.parse(readFileSync(path, "utf8")) as StoreFile
    } catch {
      return { claims: {} }
    }
  }
  const write = (data: StoreFile) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`)
  }

  return {
    load: async (fingerprint) => read().claims[fingerprint],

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
      let fd: number
      try {
        fd = openSync(lockPath, "wx")
      } catch {
        // A lock older than the widest plausible bridge is a crashed run, not a live one.
        let age = Infinity
        try {
          age = Date.now() - Number(JSON.parse(readFileSync(lockPath, "utf8")).at)
        } catch {
          /* unreadable lock counts as stale */
        }
        if (age < LOCK_STALE_MS) {
          throw new Error(
            `another PasswordFPC bootstrap holds ${lockPath} — wait for it, or remove the file if that run is gone`,
          )
        }
        rmSync(lockPath, { force: true })
        fd = openSync(lockPath, "wx")
      }
      try {
        writeFileSync(fd, JSON.stringify({ at: Date.now(), pid: process.pid }))
        return await fn()
      } finally {
        closeSync(fd)
        rmSync(lockPath, { force: true })
      }
    },
  }
}
