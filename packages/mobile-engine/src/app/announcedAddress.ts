// What every deposit address passes before the app shows it: the relayer was told it exists.
import { WalletError } from "@obsidion/core/errors"
import {
  railPendingOf,
  registrationPendingError,
  watchJob,
  type Session,
} from "@obsidion/front-core/headless"

export type AnnouncingSession = Pick<Session, "sipaDeposits" | "railPending" | "wakeBroadcasts">

/**
 * Settles once `address`'s broadcast landed. Until then the relayer doesn't watch the address, so
 * money sent there would stay there. Rejects once an attempt fails, or while the account's @tag still
 * registers, as no broadcast is sponsored before that. The broadcast stays owed either way, and
 * asking again runs it at once. `unowed` answers for an address that owes no broadcast: null when it
 * was announced without one, undefined while one is still to come.
 */
export async function announced(
  { sipaDeposits, railPending, wakeBroadcasts }: AnnouncingSession,
  address: string,
  unowed: () => WalletError | null | undefined = () =>
    new WalletError("deposit.addressUnpublished"),
): Promise<void> {
  // One that failed waits out a backoff, which nobody is meant to sit through.
  await sipaDeposits.apply(address, { type: "broadcastRetry" })
  wakeBroadcasts()
  let failures: number | undefined
  const refused = await watchJob(sipaDeposits.view, address, (job): Error | null | undefined => {
    if (!job) return unowed()
    if (job.state === "landed") return null
    failures ??= job.failures
    if (job.state !== "queued") return undefined
    // A retry clears `retryAt` and leaves `wait`, so only a wait with a time is this attempt's.
    if (job.wait === "registration" && job.retryAt !== undefined)
      return registrationPendingError(railPendingOf(railPending.get()) || { pending: "message" })
    return job.failures > failures
      ? new WalletError(job.failure?.code ?? "deposit.broadcastFailed")
      : undefined
  })
  if (refused) throw refused
}
