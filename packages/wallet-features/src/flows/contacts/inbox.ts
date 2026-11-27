/**
 * The account's XMTP inbox over its client: payment requests arrive through the driver,
 * gated on the sender and its Registry binding. A fresh installation first imports the history of
 * the account's other installations, and once one catch-up drain completes, or after a bounded wait
 * (KTD-10), the inbox reads "ready" and publishes its own history for them. Transfer receive is
 * chain-native (the `transferScan` task) and independent of XMTP.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  RequestReceiver,
  XmtpInboxReceiverDriver,
  importHistory,
  startArchivePublisher,
  startHistoryImporter,
  withTimeout,
  type Contacts,
  type DeviceSyncPort,
  type Requests,
  type Session,
  type XmtpClientManagerLike,
  type XmtpCursors,
} from "@obsidion/front-core/headless"
import {
  createRequestBindingResolver,
  createRequestSenderPolicy,
  createRequestStoreWrites,
} from "./inboxPorts"

/** Bound on the KTD-10 catch-up gate: after this the inbox reads "ready" with local content. */
const XMTP_CATCH_UP_TIMEOUT_MS = 120_000

export type InboxState = "idle" | "catching-up" | "ready"

/** What the inbox runs over: the account's client, which it closes when it stops. */
export type InboxClient = XmtpClientManagerLike &
  DeviceSyncPort & { readonly isFirstInstallation: boolean; close(): void }

export interface InboxInput {
  networkId: string
  identity: Session["identity"]
  requests: Requests
  contacts: Contacts
  xmtpCursors: XmtpCursors
  /** Whether the network has XMTP's history server: `local` has none. */
  deviceSync: boolean
  /** A tag's Registry binding over a fresh manifest. */
  verifyTag(tag: string): Promise<{ xmtpAddress?: string } | null>
  /** The Settings toggle: whether someone who isn't a contact may send requests. */
  allowNonContactRequests(): boolean
  onState(state: InboxState): void
  /** Wall time, ms epoch: a received request's row is stamped with it. */
  now(): number
}

/** The inbox over an already-constructed client; closing the handle closes the client. */
export async function startInbox(
  client: InboxClient,
  signal: AbortSignal,
  {
    networkId,
    identity,
    requests,
    contacts,
    xmtpCursors,
    deviceSync,
    verifyTag,
    allowNonContactRequests,
    onState,
    now,
  }: InboxInput,
): Promise<{ close(): void }> {
  // KTD-10: a fresh installation pulls history from the account's other installations. Must
  // finish before the driver starts so its cursors still sit at zero.
  if (deviceSync && client.isFirstInstallation) {
    await importHistory(client, console)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    if (signal.aborted) throw new Error("xmtp client construction abandoned")
  }

  const receiverLogger = {
    warn: (message: string, context?: Record<string, unknown>) => {
      if (context) console.warn(message, context)
      else console.warn(message)
    },
  }

  // Sender- and binding-gated — see RequestReceiver.
  const requestReceiver = new RequestReceiver(
    createRequestStoreWrites(requests, now),
    receiverLogger,
    createRequestBindingResolver(verifyTag),
    createRequestSenderPolicy(contacts, allowNonContactRequests),
  )

  const driver = XmtpInboxReceiverDriver.getOrCreate({
    xmtp: client,
    requestReceiver,
    currentAccount: async () => {
      const own = identity.get().value
      // Nameless accounts have no messaging identity yet: XMTP rows key on the tag.
      if (!own?.handle) return null
      // The driver stamps received rows with the rollup id.
      return { tag: own.handle, l2Address: own.address, rollupId: networkId }
    },
    cursors: xmtpCursors,
  })

  // KTD-10 catch-up: start the loop + stream, then flip the inbox to "ready" once one full drain
  // completes — or after XMTP_CATCH_UP_TIMEOUT_MS, whichever comes first, so a wedged drain can't
  // pin "catching-up" forever (the drain keeps running in the background; local content shows
  // meanwhile). Not awaited here: client construction is bounded by the lifecycle's own timeout.
  let disposed = false
  let stopPublisher: (() => void) | null = null
  onState("catching-up")
  await driver.start()
  if (signal.aborted) {
    onState("idle")
    XmtpInboxReceiverDriver.resetInstance()
    // The driver's first poll is already queued; a closed client is what stops it.
    client.close()
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error("xmtp client construction abandoned")
  }
  const stopImporter = deviceSync ? startHistoryImporter(client, console) : null
  void driver.startStream()
  const drain = driver
    .pollNow()
    .catch((err) => console.warn("[XmtpMount] catch-up drain failed", err))
  // eslint-disable-next-line local/timer-in-view -- ZKM-2312
  void withTimeout(drain, XMTP_CATCH_UP_TIMEOUT_MS)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    .catch(() => {}) // a wedged drain flips "ready" anyway; it keeps running in the background
    .then(() => {
      if (disposed) return
      onState("ready")
      // Publish history for other installations that can access the sync group.
      if (deviceSync) stopPublisher = startArchivePublisher(client, console)
    })

  return {
    close: () => {
      disposed = true
      stopPublisher?.()
      stopImporter?.()
      onState("idle")
      XmtpInboxReceiverDriver.resetInstance()
      client.close()
    },
  }
}

/**
 * Builds the account's client and starts its inbox over it, as front-core's `openXmtpClient` builds
 * it on the web and in the mobile engine page. A request can go the moment the client exists, before
 * the inbox has caught up, so `onSender` hears the client before the inbox starts, and `null` once
 * the inbox closes or fails to start.
 */
export async function startInboxClient<C extends InboxClient>(
  createClient: () => Promise<C>,
  signal: AbortSignal,
  { onSender, ...input }: InboxInput & { onSender(client: C | null): void },
): Promise<{ close(): void }> {
  const client = await createClient()
  if (signal.aborted) {
    client.close()
    throw new WalletError("aborted", "xmtp client construction abandoned")
  }
  onSender(client)
  try {
    const inbox = await startInbox(client, signal, input)
    return {
      close: () => {
        onSender(null)
        inbox.close()
      },
    }
  } catch (err) {
    onSender(null)
    client.close()
    throw err
  }
}
