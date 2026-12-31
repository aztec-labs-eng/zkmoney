/**
 * Once per page load, account and source: the activity this browser kept for the account on retired
 * rollups, or a source generation rebuilt, carried into this rollup's stores. An account switch during
 * the read drops the import, and the next boot tries again; the writes hold the session lock, so no
 * switch lands between them.
 */
import {
  importHistoricActivity,
  importHistoricContacts,
  retiredMovesHolding,
  task,
  type Session,
} from "@obsidion/front-core/headless"
import type {
  CommittedSession,
  Contacts,
  HistoricActivityImported,
  RetiredDatabase,
  Task,
  Service,
  WalletPlatform,
} from "@obsidion/front-core/headless"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1625
const imports = new Map<string, Promise<HistoricActivityImported | null>>()

/** A database from elsewhere, read only when its own marker is absent. */
export interface HistoricSource {
  key: string
  read(): Promise<RetiredDatabase>
}

type ImportSession = CommittedSession &
  Pick<Session, "transfers" | "sipaDeposits" | "withdrawals" | "moves"> & {
    sessionLock: <T>(fn: () => Promise<T>) => Promise<T>
    page: Pick<Session["page"], "config" | "chain" | "now"> & {
      platform: Pick<WalletPlatform, "session" | "storage">
    }
  }

/** This browser's retired databases, or `from` in their place. */
export function importHistoricActivityOnce(
  session: ImportSession,
  storageId: string,
  from?: HistoricSource,
): Promise<HistoricActivityImported | null> {
  const memo = `${from?.key ?? ""}\n${storageId}`
  let run = imports.get(memo)
  if (!run) {
    run = (async () => {
      // A retired move counts in the current holding's ledger: the upgrade carried its shares.
      const holding = retiredMovesHolding(
        await session.page.chain.holdings.read(),
        session.page.config.holdings,
      )
      const { platform } = session.page
      return importHistoricActivity({
        storage: platform.storage.account,
        key: from?.key,
        readOtherDatabases: from
          ? async (read) => [read(await from.read())]
          : (read) => platform.storage.account.readOtherDatabases(read),
        transactions: session.transfers,
        sipaDeposits: session.sipaDeposits,
        withdrawals: session.withdrawals,
        moves: session.moves,
        ...(holding ? { movesHolding: holding.id } : {}),
        now: session.page.now,
        ownsStorage: () => platform.session.stillCommitted(session),
        holdSession: session.sessionLock,
      })
    })()
    imports.set(memo, run)
    run.catch(() => {
      if (imports.get(memo) === run) imports.delete(memo)
    })
  }
  return run
}

/**
 * The activity and contacts this browser kept for the account on retired rollups, once per session;
 * a failed import is tried again next boot. They wait for the wallet: the rows carry its network.
 */
export function historicImports(
  wallet: Service<unknown>,
  { storageId, contacts }: { storageId: string; contacts: Contacts },
  own: ImportSession,
  imports = {
    activity: (storageId: string) => importHistoricActivityOnce(own, storageId),
    contacts: (_storageId: string, contacts: Contacts) =>
      importHistoricContacts({
        storage: own.page.platform.storage.account,
        readOtherDatabases: (read) => own.page.platform.storage.account.readOtherDatabases(read),
        contacts,
        ownsStorage: () => own.page.platform.session.stillCommitted(own),
        now: own.page.now,
        holdSession: own.sessionLock,
      }),
  },
): Task[] {
  return [
    task("historicActivity", {
      needs: { wallet },
      after: {
        firstBalance: true,
        depositsReplayed: true,
        movesReplayed: true,
        historyAtHead: true,
      },
      every: "once",
      run: async () => void (await imports.activity(storageId)),
    }),
    task("historicContacts", {
      needs: { wallet },
      every: "once",
      run: async () => void (await imports.contacts(storageId, contacts)),
    }),
  ]
}
