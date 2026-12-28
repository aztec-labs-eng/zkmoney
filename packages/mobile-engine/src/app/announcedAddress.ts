// What every deposit address passes before the app shows it: the relayer was told it exists.
import { WalletError } from "@obsidion/core/errors"
import {
  railPendingOf,
  registrationPendingError,
  watchJob,
  within,
  type Session,
} from "@obsidion/front-core/headless"

/** How long an address may take to be announced, a payment or another broadcast ahead of it included. */
const ANNOUNCED_MS = 120_000

/**
 * Settles once `address`'s broadcast landed. Until then the relayer doesn't watch the address, so
 * money sent there would stay there. Rejects once an attempt ends without landing, or while the
 * account's @tag still registers, as no broadcast is sponsored before that, and after
 * `ANNOUNCED_MS`. The broadcast stays owed either way, and asking again runs it at once or joins the
 * attempt under way. `unowed` answers for an address that owes no broadcast: null when it was
 * announced without one, undefined while one is still to come.
 */
export async function announced(
  {
    page,
    sipaDeposits,
    railPending,
    wakeBroadcasts,
  }: Pick<Session, "page" | "sipaDeposits" | "railPending" | "wakeBroadcasts">,
  address: string,
  unowed: () => WalletError | null | undefined = () =>
    new WalletError("deposit.addressUnpublished"),
): Promise<void> {
  // One that failed waits out a backoff, which nobody is meant to sit through.
  await sipaDeposits.apply(address, { type: "broadcastRetry" })
  wakeBroadcasts()
  const refused = await within(
    watchJob(sipaDeposits.view, address, (job): Error | null | undefined => {
      if (!job) return unowed()
      if (job.state === "landed") return null
      // An attempt that failed or was put off is queued for a later time. One that waits its turn,
      // as behind a payment, is due already.
      if (job.state !== "queued" || (job.retryAt ?? 0) <= page.now()) return undefined
      if (job.wait === "registration")
        return registrationPendingError(railPendingOf(railPending.get()) || { pending: "message" })
      return new WalletError((job.failures > 0 && job.failure?.code) || "deposit.broadcastFailed")
    }),
    "deposit address broadcast",
    { ms: ANNOUNCED_MS },
  ).catch((e: unknown) => {
    // `timeout` reads as a network that didn't answer. Here a payment or a proof can take that long.
    if (e instanceof WalletError && e.code === "timeout")
      return new WalletError("deposit.broadcastFailed", e.detail)
    throw e
  })
  if (refused) throw refused
}
