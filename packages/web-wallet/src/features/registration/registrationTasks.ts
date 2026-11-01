/** The registration rail's background work: detection, seeding, refunds and rail readiness. */
import {
  WalletError,
  bestEffort,
  currentRegistration,
  isRegistrationEscalated,
  loadRecords,
  readyValue,
  task,
  within,
  type PendingRegistrationRecord,
  type RegistrationRecovery,
  type RegistrationStore,
  type Resource,
  type SipaDeposits,
  type Store,
  type Task,
} from "@obsidion/front-core"
import {
  waitForRegistrationMessage,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Hex } from "viem"
import { getConfig } from "../../config/env"
import { healRegistrationDeposits, type RegistrationSeedStores } from "./registrationDepositSeed"
import { registrationCandidates, seedRegistrationCandidates } from "./registrationRederive"
import { sponsoredRailPending, type RailPending } from "./sponsoredRailReadiness"
import { hasCustody, runDetectionTick, type WebDetectionDeps } from "./webRegistration"

const FAST_MS = 5_000
const SLOW_MS = 45_000

/**
 * The delay to the next detection tick: fast while the user waits on a deposit that landed, slow
 * for a record the cadence cannot help, and never under the tick's own floor.
 */
export function detectionCadence(record: PendingRegistrationRecord | null, nextMs: number): number {
  const fast = record !== null && hasCustody(record) && !isRegistrationEscalated(record)
  return Math.max(fast ? FAST_MS : SLOW_MS, nextMs)
}

/**
 * Carries the open registration to its close. No open record, no RPC: `reads` is demanded only
 * for one. A failed tick backs off.
 */
export function registrationDetection(
  registrations: Pick<RegistrationStore, "view">,
  reads: Resource<WebDetectionDeps>,
  tick?: typeof runDetectionTick,
): Task {
  return task("registrationDetection", {
    needs: {},
    every: SLOW_MS,
    whenHidden: "pause",
    backoff: { baseMs: 30_000, maxMs: 300_000 },
    async run({ signal }) {
      const records = await within(loadRecords(registrations.view), "registrations", { signal })
      if (!currentRegistration(records)) return
      if (reads.get().status === "failed") reads.retry()
      const deps = await readyValue(reads, signal)
      const ticked = (tick ?? runDetectionTick)(deps)
      const { nextMs } = await within(ticked, "registrationDetection", { signal })
      const open = currentRegistration(registrations.view.get().records)
      return { nextMs: detectionCadence(open, nextMs) }
    },
  })
}

/** Seeding runs once per session; it waits for the identity and the secret it derives under. */
const SEEDING = { every: "once", backoff: { baseMs: 60_000, maxMs: 3_600_000 } } as const

async function unlocked(own: RegistrationSeedStores, signal: AbortSignal) {
  const identity = own.identity.get().value
  const secret = await within(own.auth.getSecretKey(), "secret", { signal })
  if (!identity?.handle || !secret) throw new WalletError("wallet.notReady", "no name or secret")
  return { handle: identity.handle, address: identity.address as Hex, secret }
}

/**
 * Seeds every registration address this wallet's name can have, once its deposits replayed, so the
 * deposit sync watches the ones a fresh device has no record of.
 */
export function registrationRederive(
  needs: { wallet: Resource<ObsidionWallet> },
  own: RegistrationSeedStores,
  candidates?: typeof registrationCandidates,
): Task {
  return task("registrationRederive", {
    ...SEEDING,
    needs,
    after: { firstBalance: true, depositsReplayed: true, movesReplayed: true },
    async run({ wallet, signal }) {
      const { handle, address, secret } = await unlocked(own, signal)
      const seeded = (candidates ?? registrationCandidates)(
        getConfig(),
        wallet.networkId,
        secret,
        handle,
        address,
        own.sipaDeposits,
      ).then((c) => seedRegistrationCandidates(c))
      await within(seeded, "registrationRederive", { signal })
    },
  })
}

/** Seeds the claim inputs the account's registrations miss on this device. */
export function registrationHeal(
  needs: { wallet: Resource<ObsidionWallet> },
  own: RegistrationSeedStores,
  heal?: typeof healRegistrationDeposits,
): Task {
  return task("registrationHeal", {
    ...SEEDING,
    needs,
    after: { firstBalance: true },
    async run({ wallet, signal }) {
      await unlocked(own, signal)
      const healed = (heal ?? healRegistrationDeposits)(own, getConfig(), wallet.networkId)
      await within(healed, "registrationHeal", { signal })
    },
  })
}

/** Remembers each refund the chain settled off the account's registration addresses. */
export function registrationRefunds(own: {
  registrations: Pick<RegistrationStore, "view">
  sipaDeposits: Pick<SipaDeposits, "view">
  recovery: Pick<RegistrationRecovery, "reconcile">
}): Task {
  return task("registrationRefunds", {
    needs: {},
    every: 15_000,
    whenHidden: "pause",
    backoff: { baseMs: 15_000, maxMs: 300_000 },
    async run({ signal }) {
      const reconciled = Promise.all([
        loadRecords(own.registrations.view),
        loadRecords(own.sipaDeposits.view),
      ]).then(([records]) => Promise.all(records.map((r) => own.recovery.reconcile(r))))
      await within(reconciled, "registrationRefunds", { signal })
    },
  })
}

const RAIL_RECHECK_MS = 12_000

/**
 * The one reader of whether the account can ride the sponsored rail: the route gate and the upgrade
 * read `railPending`. Asked again while pending, so a held screen opens on its own; a message the
 * rollup has yet to import is waited on through the node.
 */
export function sponsoredRail(
  needs: {
    wallet: Resource<ObsidionWallet>
    account: Resource<ObsidionAccount>
    contractService: Resource<ContractService>
  },
  railPending: Store<RailPending>,
  rail?: { read: typeof sponsoredRailPending; imported: typeof waitForRegistrationMessage },
): Task {
  return task("sponsoredRail", {
    needs,
    every: RAIL_RECHECK_MS,
    async run({ wallet, account, contractService, signal }) {
      if (railPending.get() === false) return
      const read = (rail?.read ?? sponsoredRailPending)({ wallet, account, contractService })
      const waiting = await within(read, "sponsoredRail", { signal })
      railPending.set(waiting)
      if (!waiting || waiting.pending !== "import") return
      const wait = rail?.imported ?? waitForRegistrationMessage
      const timeoutSeconds = RAIL_RECHECK_MS / 1000
      const imported = wait(wallet.node, waiting.messageHash, { timeoutSeconds })
      await bestEffort("timeout", within(imported, "registration message", { signal }))
      return { nextMs: 0 }
    },
  })
}
