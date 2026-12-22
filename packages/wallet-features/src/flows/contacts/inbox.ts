import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  ARCHIVE_PUBLISH_INTERVAL_MS,
  derived,
  HISTORY_REFRESH_MS,
  INBOX_BACKOFF,
  inboxTasks,
  RequestBroadcaster,
  RequestReceiver,
  XmtpInboxReceiverDriver,
  importHistory,
  openXmtpClient,
  publishArchive,
  refreshHistory,
  service,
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

const XMTP_CATCH_UP_TIMEOUT_MS = 120_000

const XMTP_HISTORY_IMPORT_TIMEOUT_MS = XMTP_CREATE_CLIENT_TIMEOUT_MS

export type InboxClient = XmtpClientManagerLike &
  DeviceSyncPort & { readonly isFirstInstallation: boolean }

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
  deviceSync: boolean
  historyImport(): Promise<void>
  verifyTag(tag: string): Promise<{ xmtpAddress?: string } | null>
  allowNonContactRequests(): boolean
  now(): number
}

export async function openInboxDriver(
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
    now,
  }: InboxInput,
): Promise<XmtpInboxReceiverDriver> {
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
    if (signal.aborted) throw new WalletError("aborted", "xmtp inbox driver abandoned")
    if (!inTime) late = imported
  }

  const receiverLogger = {
    warn: (message: string, context?: Record<string, unknown>) => {
      if (context) console.warn(message, context)
      else console.warn(message)
    },
  }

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
      if (!own?.handle) return null
      return { tag: own.handle, l2Address: own.address, rollupId: networkId }
    },
    cursors: xmtpCursors,
  })
  void late?.then(() => driver.requestHistoryReplay())
  return driver
}

export interface MessagingPort {
  supported: boolean
  deriveDbKey(): Promise<Uint8Array>
  createClient(
    dbEncryptionKey: Uint8Array,
    inbox: XmtpInbox,
    signal: AbortSignal,
  ): Promise<MessagingClient>
  deviceSync: boolean
  allowNonContactRequests(): boolean
}

export interface MessagingSession {
  account: Service<unknown>
  wallet: Service<{ networkId: string }>
  when: ReadonlyStore<boolean>
  xmtpCatchUp: Store<InboxState>
  xmtpInbox: XmtpInbox
  identity: Session["identity"]
  contacts: Contacts
  xmtpCursors: XmtpCursors
  requests: Requests
  verifyTag(tag: string): Promise<{ xmtpAddress?: string } | null>
  now(): number
}

export interface Messaging {
  client: Service<MessagingClient>
  tasks: Task[]
}

const untilAborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    signal.addEventListener("abort", () => resolve(), { once: true })
  })

export function openMessaging(port: MessagingPort, session: MessagingSession): Messaging {
  const client = openXmtpClient({
    account: session.account,
    when: session.when,
    supported: port.supported,
    deriveDbKey: port.deriveDbKey,
    createClient: (key, signal) => port.createClient(key, session.xmtpInbox, signal),
  })
  const driver = service(
    "xmtpInboxDriver",
    { from: [client, session.wallet], retry: INBOX_BACKOFF },
    ([client, wallet], signal) =>
      openInboxDriver(client, signal, {
        networkId: wallet.networkId,
        identity: session.identity,
        requests: session.requests,
        contacts: session.contacts,
        xmtpCursors: session.xmtpCursors,
        deviceSync: port.deviceSync,
        historyImport: () => importHistory(client),
        verifyTag: session.verifyTag,
        allowNonContactRequests: port.allowNonContactRequests,
        now: session.now,
      }),
  )
  let caughtUp = false
  const catchUp = task("xmtpCatchUp", {
    needs: { driver },
    every: "once",
    run: async ({ driver, signal }) => {
      const loaded = await driver.loadCursors()
      if (signal.aborted) return
      if (loaded) {
        session.xmtpCatchUp.set(caughtUp ? "refreshing" : "catching-up")
        const drain = bestEffort("unknown", driver.pollNow())
        await bestEffort(
          "timeout",
          within(drain, "xmtp catch-up drain", { ms: XMTP_CATCH_UP_TIMEOUT_MS, signal }),
        )
        if (!signal.aborted) caughtUp = true
      }
      if (!signal.aborted) {
        session.xmtpCatchUp.set(loaded ? "ready" : "stopped")
        await untilAborted(signal)
      }
      session.xmtpCatchUp.set("idle")
    },
  })
  const reading = derived(
    [session.xmtpCatchUp],
    (state) => state === "catching-up" || state === "refreshing" || state === "ready",
  )
  const deviceSync = port.deviceSync
    ? [
        task("xmtpHistoryRefresh", {
          needs: { client, driver },
          when: reading,
          every: HISTORY_REFRESH_MS,
          run: ({ client, signal }) =>
            within(refreshHistory(client), "xmtp history refresh", { signal }),
        }),
        task("xmtpArchivePublish", {
          needs: { client },
          when: derived([session.xmtpCatchUp], (state) => state === "ready"),
          every: ARCHIVE_PUBLISH_INTERVAL_MS,
          run: ({ client, signal }) =>
            within(publishArchive(client, session.now), "xmtp archive publish", { signal }),
        }),
      ]
    : []
  return { client, tasks: [...inboxTasks(driver, reading), catchUp, ...deviceSync] }
}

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
    xmtpClient: Service<MessagingClient> | null
    xmtpCatchUp: ReadonlyStore<InboxState>
  }
}
