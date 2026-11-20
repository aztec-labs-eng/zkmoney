import type { CatchUp } from "./store/catchUp"
import { createContacts, type Contacts } from "./contacts/contacts"
import type { Database } from "./store/database"
import { createMilestones, type Milestones } from "./runtime/milestones"
import { createOperations, type Operations } from "./operations/operations"
import { createPaylinks, type Paylinks } from "./paylinks/paylinks"
import {
  createSipaDeposits,
  type SipaDeposits,
  type SipaDepositsDeps,
} from "./deposits/sipaDeposits"
import { createTransfers, type Transfers } from "./transfers/transfers"

export interface SessionCoreDeps {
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

export function openSessionCore(
  deps: SessionCoreDeps & { account: true },
): SessionCore & { contacts: Contacts }
export function openSessionCore(deps: SessionCoreDeps): SessionCore
export function openSessionCore(deps: SessionCoreDeps): SessionCore {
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
  return {
    sipaDeposits,
    transfers,
    operations,
    contacts: account ? createContacts({ db, now }) : null,
    paylinks: createPaylinks({ db, transfers }),
    milestones: createMilestones({ catchUp: deps.catchUp, sinceLoad: deps.sinceLoad }),
  }
}
