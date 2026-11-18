import type { ContractService } from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import {
  payDetailsLinkKey,
  readSplit,
  rebuildSplits,
  splitLinkKey,
  splitShareRows,
  task,
  type Database,
  type FieldLike,
  type IdentityView,
  type ReadonlyStore,
  type Requests,
  type Service,
  type SplitRebuildDeps,
  type SplitRecord,
  type Splits,
  type Task,
} from "@obsidion/front-core"
import type { LinkKey, ObsidionWallet } from "@obsidion/sdk"
import { bytesToHex } from "viem"

/** What the account's split bills are read and saved with. */
export interface SplitSession {
  auth: { getSecretKey(): Promise<FieldLike | undefined> }
  identity: ReadonlyStore<IdentityView>
  page: { networkId: ReadonlyStore<string | undefined> }
  db: Database
  requests: Pick<Requests, "add" | "addIfAbsent" | "markPaidOutside">
  splits: Splits
}

/** The split keys and the share requests of the signed-in account. */
export async function splitAccount(session: Omit<SplitSession, "db" | "requests" | "splits">) {
  const secret = await session.auth.getSecretKey()
  if (!secret) throw new WalletError("wallet.notReady", "no master secret")
  const identity = session.identity.get().value
  const networkId = session.page.networkId.get()
  if (!identity?.handle || !networkId) throw new WalletError("wallet.notReady", "no tag or network")
  const ctx = {
    requesterTag: identity.handle,
    requesterAddress: identity.address,
    networkId,
    payDetailsSeed: bytesToHex(payDetailsLinkKey(secret).seed),
  }
  return {
    keyAt: (index: number) => splitLinkKey(secret, index),
    shareRows: (split: SplitRecord, key: LinkKey) => splitShareRows(split, key, ctx),
  }
}

/** Reads the chain's splits into the Stores and resolves the index the next one takes. */
export async function scanSplits(
  session: SplitSession,
  read: SplitRebuildDeps["read"],
): Promise<number> {
  return rebuildSplits({
    db: session.db,
    read,
    splits: session.splits,
    requests: session.requests,
    now: () => Date.now(),
    ...(await splitAccount(session)),
  })
}

/** A failed read of the chain tries again after a minute, backing off to an hour. */
const REBUILD_BACKOFF = { baseMs: 60_000, maxMs: 3_600_000 }

/**
 * Reads the account's split bills into their Stores once per session: the splits a new device has
 * never seen, one another device made, and a share another device marked paid.
 */
export function splitsRebuild(deps: {
  wallet: Service<Pick<ObsidionWallet, "node">>
  contractService: Service<ContractService>
  session: SplitSession
}): Task {
  return task("splitsRebuild", {
    needs: { wallet: deps.wallet, contractService: deps.contractService },
    after: { historyAtHead: true },
    every: "once",
    backoff: REBUILD_BACKOFF,
    run: async ({ wallet, contractService }) => {
      await scanSplits(deps.session, (seed) => readSplit(wallet.node, contractService, seed))
    },
  })
}
