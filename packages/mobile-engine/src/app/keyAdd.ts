/**
 * A later key's add on an account with one key (P4.4, P1.7, P1.8): the web's backup passkey add,
 * for this phone's key or a backup passkey. The page holds what the web's backup sheet holds and
 * reads what it reads, over the Session's rotation work, and the screen is the one wallet-features'
 * `selectBackupScreen` picks.
 */
import { WalletError } from "@obsidion/core/errors"
import type { BackupKeyCreation } from "@obsidion/core/types"
import {
  accountRotations,
  cancelRotation,
  dismissRotation,
  fundRotation,
  liveStore,
  memoryStore,
  railPendingOf,
  recordMoved,
  rotationView,
  savedRotations,
  sealMasterKey,
  serviceStatus,
  signRotation,
  type BackupRotationRecord,
  type BackupRotationState,
  type QueryState,
  type ReadonlyStore,
  type Session,
} from "@obsidion/front-core/headless"
import { passkeyWritten } from "@obsidion/passkey-web"
import { backupPointerEntry } from "@obsidion/sdk"
import type { Address } from "viem"
import { gatedLinks } from "@obsidion/wallet-features/backupPasskey/backupEntryGate"
import type {
  AccountKeys,
  KeyLabel,
} from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
import { fundingBlock } from "@obsidion/wallet-features/flows/backupPasskey/backupAddTime"
import type { BackupStep } from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import type { BackupFlowDeps } from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import {
  chainFacts,
  savingsMoving,
  selectBackupLinks,
  unadoptedBurns,
  withdrawalInFlight,
  type ChainReads,
  type EntryFacts,
} from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyFacts"
import { startBackupAdd } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyAdd"
import { rotationDepsRead } from "@obsidion/wallet-features/flows/backupPasskey/backupRotationTask"
import {
  pendingRecord,
  selectBackupScreen,
  timeShows,
  type BackupKey,
  type BackupRead,
  type BackupScreen,
  type BackupScreenInput,
  type EntryInput,
  type KeysRead,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { stageAddNote, stageHome } from "../platform/mobilePlatform"

/** `K` names the key a later add makes, which `create` makes. */
export interface KeyAddDeps<K> {
  session: Session
  /** A fresh copy of the master key, 32 bytes, which the seal zeroes. */
  masterKey(): Uint8Array
  /**
   * Makes the key `key` names and hands it to `save`. A key `save` refuses is undone where the app
   * can undo it.
   */
  create<T>(
    key: K,
    save: (creation: BackupKeyCreation) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T>
  /** Opens the page again, which reads the add's records again, as the web's sheet reloads. */
  reload(): void
  /** What the page notes outside the account while its add runs: its @tag, or its address. */
  noteAs: string
}

/** What the app's taps do; each settles once its step ends, and a failure shows on the screen. */
export interface KeyAdd<K> {
  /** The screen, kept current while something reads it. */
  screen: ReadonlyStore<BackupScreen>
  /** The credential id of the key the saved attempt adds, once one is saved. */
  adding: ReadonlyStore<string | undefined>
  /** Opens the add's cost: its reads start. */
  start(): void
  /** Back to the account's keys: the step in flight ends, and nothing more is read for the add. */
  leave(): void
  add(key: K): Promise<void>
  approve(): Promise<void>
  /** Sends the funding at the standard speed, the only one the app offers. */
  fund(): Promise<void>
  /** Sends the move's next part, or tries it again once a send failed. */
  move(retry: boolean): Promise<void>
  /** Asks the driver about the attempt again now. */
  check(): void
  cancel(): Promise<void>
  /** Ends a finished add and reads the keys again. */
  finish(): Promise<void>
  /** Clears the failure the screen shows. */
  dismiss(): void
  retryRead(read: BackupRead): void
}

/** What the page holds of the add, as the web's sheet holds it in its state. */
interface Held {
  start?: "intro"
  busy: boolean
  failure?: BackupScreenInput["failure"]
  cancelled: boolean
  /** The attempt `start` and `failure` belong to: another attempt, or none, starts clean. */
  shown?: string | null
}

type Read = <V>(store: ReadonlyStore<V>) => V

/**
 * A store `compute` makes from the stores it reads through `read`. While something subscribes, it
 * follows each store the last computation read, so a computation that picks another store, such as
 * a query keyed on what it read before, follows that one.
 */
export function tracked<T>(initial: T, compute: (read: Read) => T): ReadonlyStore<T> {
  return liveStore(initial, {
    whileSubscribed: (set) => {
      const followed = new Map<ReadonlyStore<unknown>, () => void>()
      let queued = false
      let stopped = false
      const schedule = () => {
        if (queued) return
        queued = true
        queueMicrotask(run)
      }
      function run() {
        queued = false
        if (stopped) return
        const seen = new Set<ReadonlyStore<unknown>>()
        const value = compute((store) => {
          seen.add(store)
          if (!followed.has(store)) followed.set(store, store.subscribe(schedule))
          return store.get()
        })
        for (const [store, off] of followed) {
          if (seen.has(store)) continue
          off()
          followed.delete(store)
        }
        set(value)
      }
      run()
      return () => {
        stopped = true
        for (const off of followed.values()) off()
        followed.clear()
      }
    },
  })
}

const ROLES: Record<KeyLabel, BackupKey["role"]> = {
  "Sign-up": "sign-up",
  "Backup": "backup",
  "Unknown key": "unknown",
}

/**
 * The account's keys as the screen reads them, undefined while the read is out, and the L1 account
 * they are installed on once read.
 */
export function keysRead(state: QueryState<AccountKeys | "unverified"> | undefined): {
  keys: KeysRead
  owner?: Address
  /** `keys` is an earlier read while a new one is out. */
  refreshing?: true
} {
  if (!state || state.status === "pending") return { keys: undefined }
  if (state.status === "failed" || state.error !== undefined) return { keys: "unreadable" }
  if (state.value === "unverified") return { keys: "unverified" }
  const { rows, authKeyCount, owner } = state.value
  const keys = rows.map(
    (row): BackupKey => ({
      pubkeyHex: row.pubkeyHex,
      role: ROLES[row.label],
      signsHere: row.signsHere,
      ...(row.provider && { provider: row.provider }),
    }),
  )
  return {
    keys: { keys, count: authKeyCount },
    owner,
    ...(state.refreshing && { refreshing: true }),
  }
}

/** `owner`'s saved record, none, or why none can be told yet. */
export function savedFor(
  records: Parameters<typeof savedRotations>[0],
  owner: string | undefined,
): BackupRotationState {
  const current = savedRotations(records)
  if (typeof current === "string") return current
  if (owner === undefined) return current[0] ?? null
  const key = owner.toLowerCase()
  return current.find((record) => record.owner.toLowerCase() === key) ?? null
}

/** The chain is read once the boot's balance and move replay are in, as the web's add waits. */
const READ_AFTER = { firstBalance: true, movesReplayed: true } as const

/** The chain's read as the add shows it: checking while it reads, again included. */
const chainRead = (s: QueryState<ChainReads & { token: string }>) =>
  s.status === "pending" || s.refreshing
    ? ("checking" as const)
    : s.status === "failed" || s.error !== undefined
    ? ("unreadable" as const)
    : s.value

/** The app runs the add on a phone, which offers no place picker. */
const PHONE = { phone: true }

/** What a step's failure is classified by: the app's sheets throw `aborted` when closed. */
const PASSKEY: BackupScreenInput["passkey"] = {
  isCancelled: (error) => error instanceof WalletError && error.code === "aborted",
  written: passkeyWritten,
  // The app records no manager for a passkey.
  providerName: () => undefined,
}

export function openKeyAdd<K>({
  session,
  masterKey,
  create,
  reload,
  noteAs,
}: KeyAddDeps<K>): KeyAdd<K> {
  const held = memoryStore<Held>({ busy: false, cancelled: false })
  const change = (next: Partial<Held>) => held.set({ ...held.get(), ...next })
  // Read once the screen is, so an add the app never opens builds nothing.
  let synced: ReadonlyStore<boolean> | undefined
  const keysOf = (address: string | undefined) =>
    address ? session.accountKeys(address) : undefined
  const work = session.backupRotation

  /** The web's entry facts over the Session: the chain's, the open paylinks and the Savings moves. */
  const facts = (read: Read, address: string): EntryInput["facts"] => {
    const ready = read((synced ??= session.milestones.passed(READ_AFTER)))
    const balance = read(session.balances.view).main?.atomic
    const chain = ready ? chainRead(read(session.backupChainReads(address, balance))) : "checking"
    if (typeof chain === "string") return chain
    const withdrawals = read(session.withdrawals.list)
    const moves = read(session.moves.view)
    const rescanned = read(session.paylinkSweep.rescanned)
    const links = selectBackupLinks(
      rescanned,
      read(session.reads.open),
      read(session.operations.view),
      {
        account: address,
        network: read(session.page.networkId),
        token: chain.token,
        nowSec: Math.floor(read(session.page.wallClock) / 1000),
      },
    )
    const open = gatedLinks({
      links,
      adopted: unadoptedBurns(moves.records, withdrawals.records) === 0,
      moves,
      withdrawalsHydrated: withdrawals.hydrated,
      holdingsPending: false,
      synced: ready,
      replayed: read(session.savingsReplayed),
    })
    if (typeof open === "string") return open
    const facts: EntryFacts = {
      ...chainFacts({ ...chain, refunds: open.open.map((row) => row.amountAtomic) }),
      links: open.open.length,
      ...(open.hold && { linkHold: open.hold }),
      savingsMoving: savingsMoving(moves.records, withdrawals.records),
      withdrawalInFlight: withdrawalInFlight(withdrawals.records),
      // The app runs no upgrade and reads no older version.
      historicBalance: false,
      upgradeUnfinished: false,
    }
    return facts
  }

  /** What the add's conditions are read from, once the person opened its cost. */
  const entry = (read: Read, address: string, verified: boolean): EntryInput => {
    const allowance = session.sponsoredAllowance
    const rail = railPendingOf(read(session.railPending))
    return {
      allowance: allowance ? read(allowance.snapshot) : { status: "unavailable", error: undefined },
      facts: verified ? facts(read, address) : "checking",
      railFailed: !!rail && rail.pending === "read-error",
      ...(rail !== undefined && { registering: rail !== false }),
      device: PHONE,
    }
  }

  /** The attempt's funding as the withdrawal tracker has it; each send writes the same row. */
  const fundingRow = (read: Read, record: BackupRotationRecord | null) => {
    const localId = record?.fundings.at(-1)?.localId
    if (localId === undefined) return undefined
    return read(session.withdrawals.list).records.find((row) => row.localId === localId)
  }

  /** The move's tokens, read on the attempt's last step, which names each balance by them. */
  const tokens = (read: Read, record: BackupRotationRecord | null): Partial<BackupScreenInput> => {
    const moving =
      record?.phase === "rerooted" || record?.phase === "moved" || record?.attention === "move"
    if (!moving) return {}
    const tuple = read(session.page.chain.feeTokenBridgeTuple)
    const holdings = read(session.page.chain.holdings)
    const main = tuple.status === "ready" ? tuple.value?.l2Token : undefined
    if (!main || holdings.status !== "ready") return {}
    return { tokens: { main, savings: holdings.value.holdings.map((h) => h.held.l2Token) } }
  }

  const screen = tracked<BackupScreen>({ id: "loading", rotation: false }, (read) => {
    const { busy, cancelled, shown, ...taps } = read(held)
    const address = read(session.identity).value?.address
    const keysQuery = keysOf(address)
    const { keys, owner, refreshing } = keysRead(keysQuery && read(keysQuery))
    const saved = savedFor(read(rotationView(session)), owner)
    const record = pendingRecord(keys, saved)
    const attempt = record?.attemptId ?? null
    if (shown !== attempt)
      queueMicrotask(() => {
        const now = held.get()
        if (now.shown === attempt) return
        change({
          shown: attempt,
          ...(now.shown !== undefined && { start: undefined, failure: undefined }),
        })
      })
    const { start, failure } = shown === undefined || shown === attempt ? taps : {}
    const walletBuilt = serviceStatus(read(session.wallet)) === "ready"
    const drive = record && work ? read(work.drives).get(record.owner.toLowerCase()) : undefined
    const deps =
      record && work
        ? rotationDepsRead(
            serviceStatus(read(work.account)),
            serviceStatus(read(work.deps(record.owner))),
          ).status
        : "loading"
    const funding = fundingRow(read, record)
    const input: BackupScreenInput = {
      keys,
      ...(refreshing && { keysRefreshing: true }),
      saved,
      deps: !walletBuilt ? "none" : deps === "loading" ? "building" : deps,
      ...(drive && { drive }),
      ...tokens(read, record),
      operations: read(session.operations.view),
      ...(funding && { funding }),
      passkey: PASSKEY,
      laptop: false,
      ...(start && { start }),
      ...(failure && { failure }),
      busy,
      cancelled,
      now: read(session.page.wallClock),
    }
    if (timeShows(input)) {
      const release = read(session.backupAddRelease(fundingBlock(funding)))
      if (release.status === "failed") input.releaseFailed = true
      else if (release.status === "ready") {
        if (fundingBlock(funding) === undefined && release.error !== undefined)
          input.releaseFailed = true
        else input.release = release.value
      }
    }
    if (walletBuilt && address && start && !record)
      input.entry = entry(read, address, typeof keys === "object")
    return selectBackupScreen(input)
  })

  /** The keys' owner and the pending record as they stand now. */
  const current = () => {
    const { keys, owner } = keysRead(keysOf(session.identity.get().value?.address)?.get())
    return { owner, record: pendingRecord(keys, savedFor(rotationView(session).get(), owner)) }
  }

  /**
   * Notes that the key set's account keeps this account's records, before the funding can move
   * the account there: a passkey that signs in on the key set's account then finds the add's move.
   */
  const keepHome = async ({ plan }: BackupRotationRecord) => {
    const { id } = session.namespace
    if (plan && id) await session.database.write(async (w) => stageHome(w, plan.address, id))
  }
  /**
   * Notes outside the account that its add runs, before the funding can go: after any reload, the
   * welcome then holds Remove and another account's way in, which would delete the add's records.
   * A note that fails to save stops the funding, and the person's retry saves it again.
   */
  const noteRuns = () => session.database.write(async (w) => stageAddNote(w, noteAs))

  // Each step's command, which the next step and a leave abort.
  let command: AbortController | undefined
  const run = async (
    step: BackupStep,
    action: (signal: AbortSignal) => Promise<unknown>,
    record?: BackupRotationRecord,
  ) => {
    command?.abort()
    const own = (command = new AbortController())
    change({ busy: true, failure: undefined })
    try {
      await action(own.signal)
    } catch (error) {
      if (own.signal.aborted || recordMoved(error)) return
      change({ failure: { step, error, ...(record && { attemptId: record.attemptId }) } })
    } finally {
      if (command === own) change({ busy: false })
    }
  }
  /** A step over the pending record, once its dependencies are built. */
  const onRecord = async (
    step: BackupStep,
    action: (deps: BackupFlowDeps, record: BackupRotationRecord) => Promise<unknown>,
  ) => {
    const { record } = current()
    if (!record || !work) return
    await run(
      step,
      async (signal) => action(await work.deps(record.owner).ready(signal), record),
      record,
    )
  }

  const adding = tracked<string | undefined>(undefined, (read) => {
    const keysQuery = keysOf(read(session.identity).value?.address)
    const { keys, owner } = keysRead(keysQuery && read(keysQuery))
    return pendingRecord(keys, savedFor(read(rotationView(session)), owner))?.backup.credentialId
  })

  return {
    screen,
    adding,
    start: () => change({ start: "intro", failure: undefined }),
    leave: () => {
      command?.abort()
      change({ start: undefined, failure: undefined, busy: false })
    },
    add: async (key) => {
      const { owner } = current()
      if (!owner) return
      await run("add", async (signal) => {
        await startBackupAdd(
          {
            owner,
            masterKey,
            create: (save, signal) => create(key, save, signal),
            passkey: session.page.platform.passkey,
            store: accountRotations(session),
            // The app runs no upgrade, so none is left to finish.
            upgradeUnfinished: () => false,
            seal: sealMasterKey,
            sealPointer: backupPointerEntry,
            now: session.page.now,
          },
          signal,
        )
        change({ cancelled: false })
      })
    },
    approve: () =>
      onRecord("approve", async (deps, record) => {
        const signed = await signRotation(deps, record, await deps.prepare(record))
        await keepHome(signed)
        return signed
      }),
    fund: () =>
      onRecord("fund", async (deps, record) => {
        await keepHome(record)
        await noteRuns()
        return fundRotation(deps, record)
      }),
    move: async (retry) => {
      const { record } = current()
      if (!record || !work) return
      await run(
        "move",
        (signal) => (retry ? work.retry(record.owner, signal) : work.approve(record.owner, signal)),
        record,
      )
    },
    check: () => {
      change({ failure: undefined })
      const { record } = current()
      if (record) work?.check(record.owner)
    },
    cancel: () =>
      onRecord("cancel", async (deps, record) => {
        await cancelRotation(deps, record)
        change({ cancelled: true })
      }),
    finish: () =>
      onRecord("finish", async (deps, record) => {
        await dismissRotation(deps, record)
        const address = session.identity.get().value?.address
        if (address) session.accountKeys(address).refresh()
      }),
    dismiss: () => change({ failure: undefined }),
    retryRead: (read) => {
      const address = session.identity.get().value?.address
      if (read === "keys" && address) return session.accountKeys(address).refresh()
      if (read === "records") return reload()
      if (read === "deps") {
        const { record } = current()
        if (!record || !work) return
        const deps = work.deps(record.owner)
        const { retries } = rotationDepsRead(
          serviceStatus(work.account.get()),
          serviceStatus(deps.get()),
        )
        return retries === "account" ? work.account.retry() : deps.retry()
      }
      if (read === "entry") {
        session.paylinkSweep.recheck()
        session.sponsoredAllowance?.refresh()
        const balance = session.balances.view.get().main?.atomic
        if (address) session.backupChainReads(address, balance).refresh()
        session.backupAddRelease(undefined).refresh()
      }
    },
  }
}
