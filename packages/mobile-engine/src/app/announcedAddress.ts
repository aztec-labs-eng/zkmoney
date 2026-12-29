// What every deposit address passes before the app shows it: the relayer was told it exists.
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  broadcastJob,
  broadcastState,
  derived,
  memoryStore,
  railPendingOf,
  registrationPendingError,
  until,
  type BroadcastJob,
  type Session,
} from "@obsidion/front-core/headless"
import type { Lifecycle } from "./lifecycle"

/**
 * How long the announcement may stand at one step with the app open: its turn, behind a payment or
 * another broadcast, its proof, or its landing.
 */
const STEP_SECONDS = 120

/**
 * How many attempts may fail with the app open, counted from the last return to it. The first may
 * meet a connection the trip away closed.
 */
const OPEN_FAILURES = 2

/** The pause after an attempt that failed with the app open, for the network to come back. */
const RETRY_MS = 5_000

/** How an attempt ended: with no `error` once the broadcast is in a block. */
interface Ended {
  error?: Error | null
  /** The broadcast is still owed, as the attempt `failed` or was `putOff`. */
  owed?: "failed" | "putOff"
}

/**
 * Settles once `address`'s broadcast is in a block. Until then the relayer doesn't watch the
 * address, so money sent there would stay there. Rejects while the account's @tag still registers,
 * as no broadcast is sponsored before that, once `OPEN_FAILURES` attempts failed, and once the
 * broadcast stood at one step for `STEP_SECONDS`. The broadcast stays owed either way, and asking
 * again runs it at once or joins the attempt under way. `unowed` answers for an address that owes no
 * broadcast: null when it was announced without one, undefined while one is still to come.
 * `blockIsEnough` says whether the block alone ends the wait, or the broadcasts task's record must.
 *
 * Whoever adds money may leave for an exchange while they wait, so only time and failures with the
 * app open count. An attempt the app left during may have been cut by the phone, so once the app is
 * back it runs again at once. The broadcasts task asks the chain first, so it doesn't send one that
 * got through again. The wait holds background time from its start to its end, not only until the
 * record says `sent`: that comes just before the upload to the node, which a suspended app cuts.
 */
export async function announced(
  {
    page,
    sipaDeposits,
    operations,
    wallet,
    railPending,
    wakeBroadcasts,
  }: Pick<
    Session,
    "page" | "sipaDeposits" | "operations" | "wallet" | "railPending" | "wakeBroadcasts"
  >,
  address: string,
  backgroundWork: Lifecycle["backgroundWork"],
  unowed: () => WalletError | null | undefined = () =>
    new WalletError("deposit.addressUnpublished"),
  blockIsEnough: () => boolean = () => true,
): Promise<void> {
  const { visible, seconds } = page
  const state = () => broadcastJob(sipaDeposits.view.get().records, address)?.state
  if (state() === "landed") return

  const ended = (job: BroadcastJob | undefined): Ended | undefined => {
    if (!job) {
      const error = unowed()
      return error === undefined ? undefined : { error }
    }
    if (job.state === "landed") return {}
    // An attempt that failed or was put off is queued for a later time. One that waits its turn, as
    // behind a payment, is due already.
    if (job.state !== "queued" || (job.retryAt ?? 0) <= page.now()) return undefined
    if (job.wait === "registration")
      return {
        error: registrationPendingError(railPendingOf(railPending.get()) || { pending: "message" }),
        owed: "putOff",
      }
    if (job.failures === 0)
      return { error: new WalletError("deposit.broadcastFailed"), owed: "putOff" }
    return {
      error: new WalletError(job.failure?.code || "deposit.broadcastFailed"),
      owed: "failed",
    }
  }

  /** The broadcast's transaction while the record says `sent`: its Operation holds the hash. */
  const sentTx = () => {
    const job = broadcastJob(sipaDeposits.view.get().records, address)
    if (job?.state !== "sent") return undefined
    return operations.view.get().records.find((r) => r.operationId === job.operationId)?.txHash
  }

  /**
   * True once the node says the broadcast is in a block, by the rule the broadcasts task lands it
   * by. The task hears it later: its send ends only once the PXE caught up with the chain, which
   * can take many seconds on a phone, and the relayer doesn't wait for that.
   */
  const inBlock = memoryStore(false)
  let reading = false
  const readBlock = async () => {
    const txHash = sentTx()
    if (!txHash || reading || !blockIsEnough()) return
    reading = true
    const state = await bestEffort(
      "unknown",
      wallet.ready().then((ready) => broadcastState(ready, txHash)),
    )
    reading = false
    if (state === "included") inBlock.set(true)
  }

  /** The attempt under way, or the next one, to its end. */
  const attempt = async (): Promise<Ended> => {
    const stuck = new AbortController()
    let step = state()
    let stood = 0
    const offSeconds = seconds.subscribe(() => {
      void readBlock()
      if (state() !== step) {
        step = state()
        stood = 0
      }
      // A page the phone suspended ticks once as it runs again, however long it was away.
      if (visible.get() && ++stood >= STEP_SECONDS) stuck.abort()
    })
    void readBlock()
    const end = await until(
      derived([sipaDeposits.view, inBlock] as const, ({ records, loaded }, included) =>
        included ? {} : loaded ? ended(broadcastJob(records, address)) : undefined,
      ),
      (over) => over,
      stuck.signal,
    )
    offSeconds()
    const detail = `${step ?? "not owed"} for ${STEP_SECONDS}s`
    return end ?? { error: new WalletError("deposit.broadcastFailed", detail) }
  }

  let failures = 0
  /** The app left since the attempt under way was asked for, so the phone may have cut it. */
  let away = !visible.get()
  const offVisible = visible.subscribe(() => {
    if (visible.get()) return
    away = true
    failures = 0
  })
  const landed = async () => {
    for (;;) {
      // One that failed waits out a backoff, which nobody is meant to sit through.
      await sipaDeposits.apply(address, { type: "broadcastRetry" })
      // One that runs already may be one the task ran again while the app was away.
      if (state() === "queued") away = !visible.get()
      wakeBroadcasts()
      const { error, owed } = await attempt()
      if (!error) return
      // The task may run it again by itself meanwhile.
      if (owed && away) await until(visible, (shown) => shown || undefined)
      else if (owed === "failed" && ++failures < OPEN_FAILURES)
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
      else throw error
    }
  }
  try {
    await backgroundWork("depositAddress", landed)
  } finally {
    offVisible()
  }
}
