/**
 * WebXmtpClient — browser-sdk implementation of front-core's `XmtpClientManagerLike` port.
 *
 * Identity: the inbox signer is the wallet's bootstrap EOA (`deriveBootstrapKey(msk)`),
 * the address the oxide account publishes as `bootstrapOwner()`, so senders reach the inbox by
 * name and the inbox has exactly one identity; the OPFS DB is encrypted under the shared
 * `deriveKeyFromSecret(msk, "xmtp-store")` key (never persisted). Warm start (`Client.build`) runs
 * once this device built an installation for the account's identity (`XmtpInbox`), and keeps the
 * client only while the network still lists its installation in the inbox. Cold start
 * (`Client.create`) registers a fresh installation, first revoking the inbox's least recently active
 * one when the inbox is at XMTP's per-inbox installation cap. A warm start whose local DB holds no
 * registered installation, or that keeps failing to build, falls back to the cold path, and so
 * does one whose installation another device revoked, once its local DB is deleted. Adapter methods
 * normalize browser-sdk shapes to the port DTOs: bigint `sentAtNs` passes straight through, numeric
 * consent enums map to the driver's `"allowed" | "unknown" | "denied"` strings.
 */

import {
  Client,
  ConsentState,
  IdentifierKind,
  LogLevel,
  Opfs,
  SortDirection,
  createBackend,
  getInboxIdForIdentifier,
  type ClientOptions,
  type Conversation,
  type DecodedMessage,
  type Dm,
  type Identifier,
  type Installation,
  type KeyPackageStatus,
  type Signer,
} from "@xmtp/browser-sdk"
import { hexToBytes } from "viem"
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import { WalletError, bestEffort, bestEffortSync } from "@obsidion/core/errors"
import type { XmtpInbox } from "../../engine/messaging/xmtpInbox"
import type { Page } from "../../engine/page/page"
import { clockPasses } from "../../engine/store/clock"
import { deriveBootstrapKey, type FieldLike } from "../../oxide/oxideAccountKeys"
import type { DeviceSyncPort } from "../../xmtp/deviceSync"
import type {
  IXmtpSender,
  InboxConversation,
  InboxMessage,
  XmtpClientManagerLike,
} from "../../xmtp/types"
import { buildConnectBack, type AztecPaymentRequestContent } from "@obsidion/sdk"
import { webConnectBackCodec, webPaymentRequestCodec, webXmtpCodecs } from "./codecs"

export type WebXmtpEnv = "local" | "dev" | "production"

/** XMTP's per-inbox installation limit. Registration fails once an inbox holds this many. */
const XMTP_INSTALLATION_CAP = 10

/** One eviction per inbox per window, so a retry loop cannot empty the inbox device by device. */
const XMTP_REVOKE_COOLDOWN_MS = 10 * 60_000

/** At 10/10 a cap check lost to a transient error hands `Client.create` a full inbox, so retry it. */
const XMTP_CAP_CHECK_ATTEMPTS = 3
const XMTP_CAP_CHECK_BACKOFF_MS = 500

const XMTP_ABANDONED = "xmtp cold start abandoned"

// Driver's receive set: allowed + unknown, denied excluded.
const RECEIVE_CONSENT_STATES = [ConsentState.Allowed, ConsentState.Unknown]

type PageClock = Pick<Page, "now" | "seconds">
type NativeConversation = Conversation<unknown>
type NativeClient = Client<unknown>

interface WrappedConversation extends InboxConversation {
  native: NativeConversation
}

export interface WebXmtpClientOptions {
  /** In-memory master secret (aztec `Fr`, structural). */
  msk: FieldLike
  /** The shared `deriveKeyFromSecret(msk, "xmtp-store")` key. */
  dbEncryptionKey: Uint8Array
  env: WebXmtpEnv
  inbox: XmtpInbox
  /** The page's clock: the waits between attempts and the revoke cooldown read it. */
  clock: PageClock
  /** Fires if the tab lifecycle gives up on this attempt; `create` then starts no further SDK call. */
  signal?: AbortSignal
}

/** An EOA as an XMTP signer: the wallet's bootstrap EOA, or a throwaway key nobody keeps. */
export function eoaXmtpSigner(eoa: PrivateKeyAccount): {
  signer: Signer
  identifier: Identifier
} {
  const identifier: Identifier = {
    identifier: eoa.address,
    identifierKind: IdentifierKind.Ethereum,
  }
  const signer: Signer = {
    type: "EOA",
    getIdentifier: () => identifier,
    signMessage: async (message: string) => hexToBytes(await eoa.signMessage({ message })),
  }
  return { signer, identifier }
}

/** Which of `addresses` `client` can message, keyed as the SDK returns them. */
export async function canMessageOn(
  client: NativeClient,
  addresses: string[],
): Promise<Record<string, boolean>> {
  const identifiers: Identifier[] = addresses.map((address) => ({
    identifier: address,
    identifierKind: IdentifierKind.Ethereum,
  }))
  return Object.fromEntries(await client.canMessage(identifiers))
}

/**
 * Opens (or finds) `client`'s DM with `peerAddress` and sends `content` encoded by `codec`;
 * resolves to the XMTP message id. browser-sdk v7 sends pre-encoded content: the shared codec
 * produces the wire bytes.
 */
export async function sendEncoded<T>(
  client: NativeClient,
  peerAddress: string,
  codec: { encode(content: T): unknown; shouldPush(content: T): boolean },
  content: T,
): Promise<string> {
  const dm = await client.conversations.createDmWithIdentifier({
    identifier: peerAddress,
    identifierKind: IdentifierKind.Ethereum,
  })
  const encoded = codec.encode(content)
  return dm.send(encoded as Parameters<typeof dm.send>[0], {
    shouldPush: codec.shouldPush(content),
  })
}

/**
 * Waits between attempts to open the OPFS database: warm-start builds, and the delete of a revoked
 * installation's database. A closed client lets go of the database a moment after `close()`
 * returns, and WebKit releases a reloaded page's handles lazily, so a build that throws is usually
 * a database still held for a moment, not a missing installation.
 */
export const XMTP_BUILD_RETRY_MS = [1_000, 1_000, 2_000]

/**
 * `Client.build`, except that a failed build is closed: `Client.build` drops the client, and its
 * worker keeps holding whatever of the OPFS database it opened, so every later open on the page
 * would fail too.
 */
async function buildClient(
  identifier: Identifier,
  clientOptions: ClientOptions,
): Promise<NativeClient> {
  const client = new Client({ ...clientOptions, disableAutoRegister: true }) as NativeClient
  try {
    await client.init(identifier)
    return client
  } catch (err) {
    closeQuietly(client)
    throw err
  }
}

/**
 * Build against the local DB; undefined when it holds no registered installation (wallet
 * re-create, OPFS wipe, env switch) so the caller cold-starts via `Client.create`. A build that
 * throws is retried first: a cold start on a database still held would fail too, and could revoke
 * an installation on the way. One that throws every time also cold-starts: a local DB that lost
 * its installation fails to build on a full inbox, and only the cold start's revoke frees a slot.
 * Closes the built client first — the OPFS VFS supports a single connection.
 */
async function warmStart(
  identifier: Identifier,
  clientOptions: ClientOptions,
  clock: PageClock,
  signal?: AbortSignal,
): Promise<NativeClient | undefined> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
    let built: NativeClient | undefined
    try {
      built = await buildClient(identifier, clientOptions)
      if (!signal?.aborted && (await built.isRegistered())) return built
      closeQuietly(built)
      return undefined
    } catch {
      if (built) closeQuietly(built)
      if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
      if (attempt === XMTP_BUILD_RETRY_MS.length) return undefined
      await clockPasses(clock.seconds, clock.now() + XMTP_BUILD_RETRY_MS[attempt], signal)
    }
  }
}

function closeQuietly(client: NativeClient): void {
  bestEffortSync("unknown", () => client.close(), undefined)
}

/** Where libxmtp keeps an inbox's database when the client names no `dbPath`. */
const dbPathOf = (env: WebXmtpEnv, inboxId: string) => `xmtp-${env}-${inboxId}.db3`

async function deleteOpfsFile(path: string): Promise<boolean> {
  const opfs = new Opfs()
  try {
    await opfs.init()
    return await opfs.deleteFile(path)
  } finally {
    opfs.close()
  }
}

/**
 * Deletes a revoked installation's database, so the cold start registers a new installation
 * instead of building the revoked one again. OPFS opens only once the closed client lets go of the
 * database, a moment after `close()`, so a delete that fails waits and tries again.
 */
async function discardDatabase(
  path: string,
  clock: PageClock,
  signal?: AbortSignal,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
    let deleted: boolean
    try {
      deleted = await deleteOpfsFile(path)
    } catch (err) {
      if (attempt === XMTP_BUILD_RETRY_MS.length)
        throw new WalletError("messaging.failed", "xmtp database delete failed", { cause: err })
      await clockPasses(clock.seconds, clock.now() + XMTP_BUILD_RETRY_MS[attempt], signal)
      continue
    }
    // The client was just built from it, so a miss means the path is not the database's.
    if (!deleted) throw new WalletError("invariant", `no xmtp database at ${path}`)
    return
  }
}

/**
 * `client` while the network lists its installation in the inbox. Once another device revoked it,
 * libxmtp still builds it from the local database and reports it registered, but no new
 * conversation reaches it. Then the client closes and its database goes, so the caller registers a
 * new installation. A check the network cannot answer fails the start.
 */
async function unlessRevoked(
  client: NativeClient,
  env: WebXmtpEnv,
  clock: PageClock,
  signal?: AbortSignal,
): Promise<NativeClient | undefined> {
  let inboxId: string
  try {
    const state = await client.preferences.fetchInboxState()
    if (state.installations.some((i) => i.id === client.installationId)) return client
    inboxId = state.inboxId
  } catch (err) {
    closeQuietly(client)
    throw new WalletError("messaging.failed", "xmtp inbox state read failed", { cause: err })
  }
  closeQuietly(client)
  console.warn("[xmtp] installation revoked", client.installationId)
  await discardDatabase(dbPathOf(env, inboxId), clock, signal)
  return undefined
}

/**
 * The key package statuses of `installationIds`. libxmtp serves them only to a client, and a full
 * inbox cannot build its own, so a client of a fresh identity reads them. That client never
 * registers and keeps its database in memory, so it leaves nothing on the network or the device.
 */
async function keyPackageStatuses(
  env: WebXmtpEnv,
  installationIds: string[],
): Promise<Map<string, KeyPackageStatus>> {
  const { identifier } = eoaXmtpSigner(privateKeyToAccount(generatePrivateKey()))
  const reader = await buildClient(identifier, {
    env,
    dbPath: null,
    disableDeviceSync: true,
    loggingLevel: LogLevel.Off,
  })
  try {
    return await reader.fetchKeyPackageStatuses(installationIds)
  } finally {
    closeQuietly(reader)
  }
}

/**
 * When `installation` last uploaded a key package, in seconds. libxmtp uploads a fresh one every 30
 * days while the installation's client runs, and soon after the client joins a conversation, as
 * each request or claim it receives opens one. An installation with no key package reads 0.
 */
function lastActive(installation: Installation, statuses: Map<string, KeyPackageStatus>): bigint {
  return statuses.get(installation.id)?.lifetime?.notBefore ?? 0n
}

/**
 * Revoke the inbox's least recently active installation when the inbox is at the cap and this
 * origin has not revoked one recently. Runs before the client is built: libxmtp refuses to build an
 * installation for a full inbox, and a failed build leaves its worker holding the OPFS database.
 * A revoked device that comes back registers a new installation at its next start.
 */
async function freeInstallationSlot(
  signer: Signer,
  identifier: Identifier,
  env: WebXmtpEnv,
  inbox: XmtpInbox,
  now: () => number,
  signal?: AbortSignal,
): Promise<void> {
  const backend = await createBackend({ env })
  if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
  const inboxId = await getInboxIdForIdentifier(backend, identifier)
  if (!inboxId) return
  if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
  const [state] = await Client.fetchInboxStates([inboxId], backend)
  // Above the cap (an inbox from before XMTP enforced it) one revoke would not free a slot.
  if (!state || state.installations.length !== XMTP_INSTALLATION_CAP) return
  const sinceLastRevoke = now() - ((await inbox.revokedAtMs(inboxId)) ?? 0)
  if (sinceLastRevoke >= 0 && sinceLastRevoke < XMTP_REVOKE_COOLDOWN_MS) return
  if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
  const statuses = await keyPackageStatuses(
    env,
    state.installations.map((i) => i.id),
  )
  if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
  // With no installation dated, the choice would fall to the one created first.
  if (!state.installations.some((i) => statuses.get(i.id)?.lifetime))
    throw new WalletError("messaging.failed", "no xmtp key package statuses")
  const idle = state.installations.reduce((min, i) =>
    lastActive(i, statuses) < lastActive(min, statuses) ? i : min,
  )
  // Reserve the window first: a revoke that outlives this tab's lock must still count.
  await inbox.setRevokedAtMs(inboxId, now())
  if (signal?.aborted) {
    await inbox.setRevokedAtMs(inboxId, undefined)
    throw new WalletError("aborted", XMTP_ABANDONED)
  }
  try {
    await Client.revokeInstallations(signer, inboxId, [idle.bytes], backend)
  } catch (err) {
    // Safe to retry at once: a revoke that landed anyway leaves nine, which the count check skips.
    await inbox.setRevokedAtMs(inboxId, undefined)
    throw err
  }
  console.warn(
    "[xmtp] revoked installation",
    idle.id,
    "last active",
    String(lastActive(idle, statuses)),
  )
}

async function coldStart(
  signer: Signer,
  identifier: Identifier,
  clientOptions: ClientOptions,
  env: WebXmtpEnv,
  inbox: XmtpInbox,
  clock: PageClock,
  signal?: AbortSignal,
): Promise<NativeClient> {
  for (let attempt = 1; ; attempt++) {
    if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
    const checked = await bestEffort(
      "messaging.failed",
      freeInstallationSlot(signer, identifier, env, inbox, clock.now, signal).then(() => true),
    )
    // A failed check does not block construction.
    if (checked || signal?.aborted || attempt === XMTP_CAP_CHECK_ATTEMPTS) break
    await clockPasses(clock.seconds, clock.now() + XMTP_CAP_CHECK_BACKOFF_MS * attempt, signal)
  }
  if (signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
  const client = (await Client.create(signer, {
    ...clientOptions,
    disableAutoRegister: true,
  })) as NativeClient
  if (signal?.aborted) {
    closeQuietly(client)
    throw new WalletError("aborted", XMTP_ABANDONED)
  }
  try {
    await client.register()
  } catch (err) {
    closeQuietly(client)
    throw err
  }
  return client
}

export class WebXmtpClient implements XmtpClientManagerLike, IXmtpSender, DeviceSyncPort {
  private constructor(
    private readonly client: NativeClient,
    /** This wallet's messaging address: the bootstrap EOA, the inbox's only identity. */
    readonly xmtpAddress: string,
    /** True on the cold `Client.create` path — the mount imports history then (KTD-10). */
    readonly isFirstInstallation: boolean,
  ) {}

  static async create(options: WebXmtpClientOptions): Promise<WebXmtpClient> {
    if (options.dbEncryptionKey.length !== 32) {
      throw new WalletError(
        "invariant",
        "dbEncryptionKey must be the 32-byte derived xmtp-store key",
      )
    }
    const bootstrap = deriveBootstrapKey(options.msk)
    const { signer, identifier } = eoaXmtpSigner(bootstrap)
    const clientOptions = {
      env: options.env,
      dbEncryptionKey: options.dbEncryptionKey,
      codecs: webXmtpCodecs,
      // Silences libxmtp's wasm tracing output and the SDK's per-action worker-bridge logging.
      // Raise to LogLevel.Debug to get either back.
      loggingLevel: LogLevel.Off,
    } as unknown as ClientOptions
    const built = await options.inbox.built(bootstrap.address)
    if (options.signal?.aborted) throw new WalletError("aborted", XMTP_ABANDONED)
    const local = built
      ? await warmStart(identifier, clientOptions, options.clock, options.signal)
      : undefined
    const warm = local && (await unlessRevoked(local, options.env, options.clock, options.signal))
    const client =
      warm ??
      (await coldStart(
        signer,
        identifier,
        clientOptions,
        options.env,
        options.inbox,
        options.clock,
        options.signal,
      ))
    const isFirstInstallation = !warm
    if (client.inboxId) await options.inbox.markBuilt(bootstrap.address, client.inboxId)
    // The installation is registered and cached either way; an abandoned attempt just lets it go.
    if (options.signal?.aborted) {
      closeQuietly(client)
      throw new WalletError("aborted", XMTP_ABANDONED)
    }
    return new WebXmtpClient(client, bootstrap.address, isFirstInstallation)
  }

  close(): void {
    this.client.close()
  }

  // ── Port surface (XmtpClientManagerLike) ──────────────────────────────────

  isReady(): boolean {
    return this.client.isReady
  }

  get installationId(): string | null {
    return this.client.installationId ?? null
  }

  async listConversations(): Promise<InboxConversation[]> {
    await this.client.conversations.sync()
    const list = await this.client.conversations.list()
    return list.map((c) => this.wrapConversation(c))
  }

  async messagesAfter(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]> {
    const native = this.nativeOf(conversation)
    await native.sync()
    return this.readMessages(native, sentNs, limit)
  }

  async messagesAfterLocal(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]> {
    return this.readMessages(this.nativeOf(conversation), sentNs, limit)
  }

  async syncAllConversations(): Promise<{ numEligible: number; numSynced: number }> {
    await this.client.conversations.syncAll(RECEIVE_CONSENT_STATES)
    // browser-sdk's syncAll returns void; the driver only awaits completion.
    return { numEligible: 0, numSynced: 0 }
  }

  async findConversation(id: string): Promise<InboxConversation | undefined> {
    const native = await this.client.conversations.getConversationById(id)
    return native ? this.wrapConversation(native) : undefined
  }

  async subscribeAllMessages(
    onMessage: (message: InboxMessage) => void,
    onClose?: () => void,
  ): Promise<() => void> {
    const stream = await this.client.conversations.streamAllMessages({
      consentStates: RECEIVE_CONSENT_STATES,
      onValue: (message) => onMessage(wrapMessage(message)),
      onEnd: () => onClose?.(),
      onFail: () => onClose?.(),
    })
    return () => {
      void bestEffort("unknown", stream.end())
    }
  }

  async getDmPeerAddresses(conversation: InboxConversation): Promise<string[]> {
    const native = this.nativeOf(conversation) as Partial<Dm<unknown>>
    if (typeof native.peerInboxId !== "function") return []
    const peerInboxId = await native.peerInboxId()
    if (!peerInboxId) return []
    // Sender verification must see identities linked or revoked since the inbox was cached.
    const states = await this.client.preferences.fetchInboxStates([peerInboxId])
    return (states?.[0]?.accountIdentifiers ?? [])
      .filter((identity) => identity.identifierKind === IdentifierKind.Ethereum)
      .map((identity) => identity.identifier)
  }

  // ── Sender surface (front-core's `IXmtpSender` + the connect-back outbox port) ─

  async canMessage(addresses: string[]): Promise<Record<string, boolean>> {
    return canMessageOn(this.client, addresses)
  }

  async sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string> {
    return sendEncoded(this.client, peerAddress, webPaymentRequestCodec, content)
  }

  async sendConnectBack(
    peerXmtp: string,
    content: { version: number; uuid: string; tag?: string },
  ): Promise<{ ok: boolean; reason?: "recipient-not-reachable" }> {
    const reachability = await this.canMessage([peerXmtp])
    if (!(reachability[peerXmtp.toLowerCase()] === true || reachability[peerXmtp] === true)) {
      return { ok: false, reason: "recipient-not-reachable" }
    }
    await sendEncoded(
      this.client,
      peerXmtp,
      webConnectBackCodec,
      buildConnectBack({ version: content.version, uuid: content.uuid, tag: content.tag }),
    )
    return { ok: true }
  }

  // ── Device sync (front-core `DeviceSyncPort`) ─────────────────────────────

  async sendSyncRequest(): Promise<void> {
    await this.client.sendSyncRequest()
  }

  async sendSyncArchive(pin: string): Promise<void> {
    await this.client.sendSyncArchive(pin)
  }

  async processSyncArchive(pin?: string): Promise<void> {
    await this.client.processSyncArchive(pin)
  }

  async syncAllDeviceSyncGroups(): Promise<unknown> {
    return this.client.syncAllDeviceSyncGroups()
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  private wrapConversation(native: NativeConversation): WrappedConversation {
    return {
      id: native.id,
      // The port maps stream messages topic -> id; browser-sdk stream messages carry
      // conversationId, so both sides of the map use the conversation id.
      topic: native.id,
      consentState: async () => consentStateToString(await native.consentState()),
      native,
    }
  }

  private nativeOf(conversation: InboxConversation): NativeConversation {
    const native = (conversation as Partial<WrappedConversation>).native
    if (!native) {
      throw new WalletError("invariant", "conversation handle did not originate from WebXmtpClient")
    }
    return native
  }

  private async readMessages(
    native: NativeConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]> {
    const messages = await native.messages({
      sentAfterNs: typeof sentNs === "bigint" ? sentNs : BigInt(sentNs),
      direction: SortDirection.Ascending,
      limit: limit === undefined ? undefined : BigInt(limit),
    })
    return messages.map(wrapMessage)
  }
}

function consentStateToString(state: ConsentState): string {
  switch (state) {
    case ConsentState.Allowed:
      return "allowed"
    case ConsentState.Denied:
      return "denied"
    default:
      return "unknown"
  }
}

function wrapMessage(message: DecodedMessage<unknown>): InboxMessage {
  const t = message.contentType
  return {
    id: message.id,
    sentNs: message.sentAtNs,
    contentTypeId: `${t.authorityId}/${t.typeId}:${t.versionMajor}.${t.versionMinor}`,
    content: () => message.content,
    topic: message.conversationId,
  }
}
