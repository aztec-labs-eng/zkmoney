import { bestEffort, WalletError } from "../errors"
import { within } from "../runtime/runtime"
import { service, type Backoff, type Service, type ServiceState } from "../runtime/service"
import type { ReadonlyStore } from "../store/store"

/** Where messaging stands, as the messaging banner shows it. */
export type MessagingState = "starting" | "ready" | "unsupported" | "failed"

/** Bound on building the client: past it the build fails, and backs off. */
export const XMTP_CREATE_CLIENT_TIMEOUT_MS = 60_000

const RETRY: Backoff = { baseMs: 5_000, maxMs: 300_000 }

export interface XmtpClientHandle {
  close(): void | Promise<void>
}

export interface XmtpClientDeps<C extends XmtpClientHandle> {
  /** The account whose keys the client derives from: it builds once the account is ready. */
  account: Service<unknown>
  /** Builds only while true, such as while the page shows and the first balance is read. */
  when: ReadonlyStore<boolean>
  /** Whether this browser can run the client at all: an unsupported one never builds it. */
  supported: boolean
  /** The shared `deriveKeyFromSecret(msk, "xmtp-store")` key. Must yield 32 bytes. */
  deriveDbKey(): Promise<Uint8Array>
  /** `signal` fires once the build times out, fails or is given up: start no further SDK work. */
  createClient(dbEncryptionKey: Uint8Array, signal: AbortSignal): Promise<C>
}

/**
 * The account's XMTP client while messaging may run: built once the account is ready and `when`
 * holds, closed when `when` stops holding or the service closes (a lock or a sign-out), bounded
 * while it builds, and built again after a failure on the service's backoff. The wallet runs in
 * one tab, so one client. An unsupported browser's build fails at once, and never again.
 */
export function openXmtpClient<C extends XmtpClientHandle>({
  account,
  when,
  supported,
  deriveDbKey,
  createClient,
}: XmtpClientDeps<C>): Service<C> {
  if (!supported)
    return service("xmtpClient", { from: [], retry: "manual" }, async () => {
      throw new WalletError("messaging.unsupported", "this browser cannot run the xmtp client")
    })
  return service(
    "xmtpClient",
    { from: [account], when, retry: RETRY, dispose: (client) => client.close() },
    async (_, signal) => {
      const attempt = new AbortController()
      const giveUp = () => attempt.abort()
      signal.addEventListener("abort", giveUp)
      let pending: Promise<C> | undefined
      try {
        const key = await deriveDbKey()
        if (key.length !== 32)
          throw new WalletError("invariant", `xmtp db key must be 32 bytes, got ${key.length}`)
        signal.throwIfAborted()
        pending = createClient(key, attempt.signal)
        return await within(pending, "xmtp client construction", {
          ms: XMTP_CREATE_CLIENT_TIMEOUT_MS,
          signal,
        })
      } catch (err) {
        attempt.abort()
        // A build given up on may still settle: close it, so the database's one connection is free.
        if (pending)
          void bestEffort(
            "unknown",
            pending.then((client) => client.close()),
          )
        throw new WalletError("messaging.failed", "xmtp client construction failed", {
          cause: err,
        })
      } finally {
        signal.removeEventListener("abort", giveUp)
      }
    },
  )
}

/** Where messaging stands: a view's selector over the client service's state. */
export function messagingState(client: ServiceState<unknown>): MessagingState {
  if (client.status === "ready") return "ready"
  if (client.status === "pending") return "starting"
  const unsupported =
    client.error instanceof WalletError && client.error.code === "messaging.unsupported"
  return unsupported ? "unsupported" : "failed"
}
