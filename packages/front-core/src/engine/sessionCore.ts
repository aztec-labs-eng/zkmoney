import type { CatchUp } from "./catchUp"
import { createContacts, type Contacts } from "./contacts"
import type { Database } from "./database"
import { createMilestones, type Milestones } from "./milestones"
import { createOperations, type Operations } from "./operations"
import { createPaylinks, type Paylinks } from "./paylinks"
import { createSipaDeposits, type SipaDeposits, type SipaDepositsDeps } from "./sipaDeposits"
import { createTransfers, type Transfers } from "./transfers"

export interface SessionCoreDeps<T extends object = object> {
  /**
   * The Session's scope of the page's Database. The caller opens it, so a Store of its own can
   * open ahead of the core's.
   */
  db: Database
  now: () => number
  /** Ms since the page loaded: when each Milestone is reached. */
  sinceLoad: () => number
  catchUp: CatchUp
  /** False for a visitor's Session, which files no registration seed and keeps no contacts. */
  account: boolean
  /** Hears a SIPA deposit address show its first funds. */
  funded?(): void
  /** Where older builds kept these Stores' records, which their first open imports. */
  legacy?: {
    sipaDeposits?: SipaDepositsDeps["legacy"]
    operations?: Parameters<typeof createOperations>[0]["legacy"]
  }
  /** The areas' Stores and Tasks, opened over the core with it. */
  slice?: SessionSlice<T>
}

/**
 * The Stores and Milestones every front's Session opens, over its scope. The caller starts the
 * Runtime over its `db` and these `milestones`, and opens its own Stores beside these.
 */
export interface SessionCore {
  sipaDeposits: SipaDeposits
  transfers: Transfers
  operations: Operations
  /** Null for a visitor. */
  contacts: Contacts | null
  paylinks: Paylinks
  milestones: Milestones
}

/**
 * An area's Stores and Tasks, opened over the core with it: each area's front-core factory makes
 * one, and a front that takes several spreads their results into one.
 */
export type SessionSlice<T extends object> = (
  core: SessionCore & Pick<SessionCoreDeps, "db" | "now">,
) => T

export function openSessionCore<T extends object = object>(
  deps: SessionCoreDeps<T> & { account: true },
): SessionCore & { contacts: Contacts } & T
export function openSessionCore<T extends object = object>(
  deps: SessionCoreDeps<T>,
): SessionCore & T
export function openSessionCore<T extends object>(deps: SessionCoreDeps<T>): SessionCore & T {
  const { db, now, account } = deps
  const sipaDeposits = createSipaDeposits({
    db,
    now,
    account,
    funded: deps.funded,
    legacy: deps.legacy?.sipaDeposits,
  })
  const transfers = createTransfers({ db, now })
  const operations = createOperations({ db, now, legacy: deps.legacy?.operations, transfers })
  const core: SessionCore = {
    sipaDeposits,
    transfers,
    operations,
    contacts: account ? createContacts({ db, now }) : null,
    paylinks: createPaylinks({ db, transfers }),
    milestones: createMilestones({ catchUp: deps.catchUp, sinceLoad: deps.sinceLoad }),
  }
  return Object.assign(core, deps.slice?.({ ...core, db, now }))
}
