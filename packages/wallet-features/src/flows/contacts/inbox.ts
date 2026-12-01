/**
 * The account's XMTP inbox over its client: payment requests arrive through the driver, gated on
 * the sender and its Registry binding. A fresh installation first imports the history of the
 * account's other installations, for a bounded wait; an import that lands later has the inbox read
 * everything again. Once one catch-up drain completes, or after a bounded wait (KTD-10), the inbox
 * reads "ready" and publishes its own history for them. It runs as a Task while
 * the client service is built. Transfer receive is chain-native (the `transferScan` task) and
 * independent of XMTP.
 */
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  RequestBroadcaster,
  RequestReceiver,
  XmtpInboxReceiverDriver,
  importHistory,
  openXmtpClient,
  startArchivePublisher,
  startHistoryImporter,
  task,
  within,
  XMTP_CREATE_CLIENT_TIMEOUT_MS,
  type Contacts,
  type DeviceSyncPort,
  type InboxState,
  type IXmtpSender,
  type ReadonlyStore,
  type Requests,
  type Service,
  type Session,
  type Store,
  type Task,
  type XmtpClientManagerLike,
  type XmtpCursors,
  type XmtpInbox,
} from "@obsidion/front-core/headless"
import type { ConnectConfirmDeps } from "./connectReceive"
import {
  createRequestBindingResolver,
  createRequestSenderPolicy,
  createRequestStoreWrites,
} from "./inboxPorts"

/** Bound on the KTD-10 catch-up gate: after this the inbox reads "ready" with local content. */
const XMTP_CATCH_UP_TIMEOUT_MS = 120_000

/** How long a fresh installation's inbox waits for its history import before it starts without it: main's bound on building the client and starting its inbox. */
const XMTP_HISTORY_IMPORT_TIMEOUT_MS = XMTP_CREATE_CLIENT_TIMEOUT_MS

/** A failed inbox start runs again after this, doubling, as the client's build does. */
const INBOX_BACKOFF = { baseMs: 5_000, maxMs: 300_000 }

/** What the inbox runs over: the account's client, which its service owns and closes. */
export type InboxClient = XmtpClientManagerLike &
  DeviceSyncPort & { readonly isFirstInstallation: boolean }

/** The account's client: the inbox reads through it, and requests and connect-backs go out on it. */
export type MessagingClient = InboxClient &
  IXmtpSender & {
    sendConnectBack: NonNullable<ConnectConfirmDeps["sendConnectBack"]>
    close(): void
  }

export interface InboxInput {
  networkId: string
  identity: Session["identity"]
  requests: Requests
  contacts: Contacts
  xmtpCursors: XmtpCursors
  /** Whether the network has XMTP's history server: `local` has none. */
  deviceSync: boolean
  /** The client's history import, which never rejects: a start that runs again joins the one still in flight. */
  historyImport(): Promise<void>
  /** A tag's Registry binding over a fresh manifest. */
  verifyTag(tag: string): Promise<{ xmtpAddress?: string } | null>
  /** The Settings toggle: whether someone who isn't a contact may send requests. */
  allowNonContactRequests(): boolean
  onState(state: InboxState): void
  /** Wall time, ms epoch: a received request's row is stamped with it. */
  now(): number
}

/**
 * The inbox over a built client; closing the handle stops the inbox and leaves the client open. A
 * fresh installation's history import is bounded: past the bound the inbox starts without it and
 * reads everything again once it lands. The start stops waiting for it on abort.
 */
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
    historyImport,
    verifyTag,
    allowNonContactRequests,
    onState,
    now,
  }: InboxInput,
): Promise<{ close(): void }> {
  // KTD-10: a fresh installation pulls history from the account's other installations before the
  // driver starts, so its cursors still sit at zero. An import that runs past the bound lands below
  // cursors the driver has moved, so the driver reads everything again once it does.
  let late: Promise<void> | undefined
  if (deviceSync && client.isFirstInstallation) {
    const imported = historyImport()
    const inTime = await bestEffort(
      "messaging.failed",
      within(imported, "xmtp history import", {
        ms: XMTP_HISTORY_IMPORT_TIMEOUT_MS,
        signal,
      }).then(() => true),
    )
    if (signal.aborted) throw new WalletError("aborted", "xmtp inbox start abandoned")
    if (!inTime) late = imported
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

  const driver = new XmtpInboxReceiverDriver({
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
  // meanwhile). Not awaited here: the client's build is bounded by its service.
  let disposed = false
  let stopPublisher: (() => void) | null = null
  onState("catching-up")
  await driver.start()
  if (signal.aborted) {
    onState("idle")
    driver.stop()
    throw new WalletError("aborted", "xmtp inbox start abandoned")
  }
  void late?.then(() => {
    if (!disposed) driver.requestHistoryReplay()
  })
  const stopImporter = deviceSync ? startHistoryImporter(client, console) : null
  void driver.startStream()
  const drain = bestEffort("unknown", driver.pollNow())
  void bestEffort(
    "timeout",
    within(drain, "xmtp catch-up drain", { ms: XMTP_CATCH_UP_TIMEOUT_MS, signal }),
  ).then(() => {
    if (disposed || signal.aborted) return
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
      driver.stop()
    },
  }
}

/** What a front that can run the client supplies; a front without it runs no messaging. */
export interface MessagingPort {
  /** Whether this browser can run the client at all. */
  supported: boolean
  /** The client's database key, derived from the account's secret. Must be 32 bytes. */
  deriveDbKey(): Promise<Uint8Array>
  /** Builds the account's client over its inbox store; `signal` fires once the build is given up. */
  createClient(
    dbEncryptionKey: Uint8Array,
    inbox: XmtpInbox,
    signal: AbortSignal,
  ): Promise<MessagingClient>
  /** Whether the network has XMTP's history server: `local` has none. */
  deviceSync: boolean
  /** The Settings toggle: whether someone who isn't a contact may send requests. */
  allowNonContactRequests(): boolean
}

/** What the account's messaging reads of its session. */
export interface MessagingSession {
  account: Service<unknown>
  wallet: Service<{ networkId: string }>
  /** Messaging runs only while true: the page shows and the first balance is read. */
  when: ReadonlyStore<boolean>
  /** Where the inbox's catch-up stands, which only the inbox Task writes. */
  xmtpCatchUp: Pick<Store<InboxState>, "set">
  xmtpInbox: XmtpInbox
  identity: Session["identity"]
  contacts: Contacts
  xmtpCursors: XmtpCursors
  requests: Requests
  verifyTag(tag: string): Promise<{ xmtpAddress?: string } | null>
  now(): number
}

/** The account's messaging: its client service, and the inbox Task that runs over it. */
export interface Messaging {
  client: Service<MessagingClient>
  inbox: Task
}

/** Settles once `signal` aborts: the inbox runs until its client goes. */
const untilAborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    signal.addEventListener("abort", () => resolve(), { once: true })
  })

/**
 * The account's client as a service, built while `when` holds, and its inbox as a once Task over
 * it. The Task runs while the client is ready and stops when it goes, so a rebuilt client starts
 * a fresh inbox. A request can go the moment the client is built, before the inbox catches up.
 */
export function openMessaging(port: MessagingPort, session: MessagingSession): Messaging {
  const client = openXmtpClient({
    account: session.account,
    when: session.when,
    supported: port.supported,
    deriveDbKey: port.deriveDbKey,
    createClient: (key, signal) => port.createClient(key, session.xmtpInbox, signal),
  })
  /** Each client's history import still in flight, so a start that runs again joins it. */
  const imports = new WeakMap<MessagingClient, Promise<void>>()
  const historyImport = (built: MessagingClient) => {
    const running = imports.get(built)
    if (running) return running
    const started = importHistory(built, console).finally(() => imports.delete(built))
    imports.set(built, started)
    return started
  }
  const inbox = task("xmtpInbox", {
    needs: { client, wallet: session.wallet },
    every: "once",
    backoff: INBOX_BACKOFF,
    run: async ({ client, wallet, signal }) => {
      const started = await startInbox(client, signal, {
        networkId: wallet.networkId,
        identity: session.identity,
        requests: session.requests,
        contacts: session.contacts,
        xmtpCursors: session.xmtpCursors,
        deviceSync: port.deviceSync,
        historyImport: () => historyImport(client),
        verifyTag: session.verifyTag,
        allowNonContactRequests: port.allowNonContactRequests,
        onState: session.xmtpCatchUp.set,
        now: session.now,
      })
      try {
        await untilAborted(signal)
      } finally {
        started.close()
      }
    },
  })
  return { client, inbox }
}

/**
 * The account's client once it is built. Rejects with its build's code, with
 * `messaging.unsupported` in a session that runs no messaging, and once `signal` aborts.
 */
export function messagingClient(
  session: Pick<Session, "xmtpClient">,
  signal?: AbortSignal,
): Promise<MessagingClient> {
  if (!session.xmtpClient)
    return Promise.reject(
      new WalletError("messaging.unsupported", "this session runs no messaging"),
    )
  return session.xmtpClient.ready(signal)
}

/**
 * Requests over the account's client: each send waits for the client to be built, and one whose
 * build fails reads as failed. Null in a session that runs no messaging.
 */
export function requestBroadcaster(
  session: Pick<Session, "xmtpClient">,
): RequestBroadcaster | null {
  if (!session.xmtpClient) return null
  return new RequestBroadcaster({
    canMessage: async (addresses) => (await messagingClient(session)).canMessage(addresses),
    sendRequest: async (peer, content) =>
      (await messagingClient(session)).sendRequest(peer, content),
  })
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** The account's XMTP client; null for a visitor, or a front that runs no messaging. */
    xmtpClient: Service<MessagingClient> | null
    /** Where the inbox's catch-up stands: "idle" while no inbox runs. */
    xmtpCatchUp: ReadonlyStore<InboxState>
  }
}
