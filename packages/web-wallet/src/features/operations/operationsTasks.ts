/**
 * The session's tasks for user transactions: once the wallet is ready, whatever an earlier tab left
 * `local` ends with its flow's record, and `sent` operations settle from the chain.
 */
import {
  bestEffort,
  task,
  type Operations,
  type Task,
  type Withdrawals,
  type ServiceInput,
} from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"

const RESOLVE_SENT_MS = 10_000

const warn = (err: unknown) =>
  console.warn("[operations] could not recover interrupted operations:", err)

/** The session's withdrawals and its operations. */
interface Stores {
  withdrawals: Withdrawals
  operations: Operations
}

/** Settles `sent` operations from the chain every 10 s while the page is visible. */
export function operationsSettle({
  wallet,
  operations,
}: {
  wallet: ServiceInput<Pick<ObsidionWallet, "node">>
  operations: Pick<Operations, "resolveSent">
}): Task {
  return task("operationsSettle", {
    needs: { wallet },
    every: RESOLVE_SENT_MS,
    run: async ({ wallet }) =>
      void (await bestEffort("unknown", operations.resolveSent(wallet.node))),
  })
}

/** Ends what an earlier tab left before submit, once per session: {@link recoverInterrupted}. */
export function interruptedSweep({
  wallet,
  activeSince,
  ...stores
}: Stores & { wallet: ServiceInput<unknown>; activeSince: () => number }): Task {
  return task("interruptedSweep", {
    needs: { wallet },
    every: "once",
    run: () => recoverInterrupted(stores, activeSince()),
  })
}

/**
 * End what an earlier tab left before submit: every operation, and the session's withdrawals.
 * One tab runs the wallet and this one starts nothing before `activeSince`, when it became the
 * active tab, so a record that started by then and holds no hash can never be sent. A flow saves
 * its hash on its operation and its own record in one write, so the two never disagree.
 */
export async function recoverInterrupted(
  { withdrawals, operations }: Stores,
  activeSince: number,
  now: number = Date.now(),
): Promise<void> {
  // A store that did not open is not empty, so nothing is failed until a later boot reads it.
  if (
    !(await bestEffort(
      "unknown",
      withdrawals.ready.then(() => true),
    ))
  )
    return
  await Promise.all([
    operations.sweep(activeSince, now).catch(warn),
    withdrawals.failInterrupted(now, now - activeSince).catch(warn),
  ])
}
