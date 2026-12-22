import { bestEffort, WalletError } from "../errors"
import { within } from "../runtime/runtime"
import { service, type Backoff, type Service } from "../runtime/service"
import type { ReadonlyStore } from "../store/store"

export const XMTP_CREATE_CLIENT_TIMEOUT_MS = 60_000

const RETRY: Backoff = { baseMs: 5_000, maxMs: 300_000 }

export interface XmtpClientHandle {
  close(): void | Promise<void>
}

export interface XmtpClientDeps<C extends XmtpClientHandle> {
  account: Service<unknown>
  when: ReadonlyStore<boolean>
  supported: boolean
  deriveDbKey(): Promise<Uint8Array>
  createClient(dbEncryptionKey: Uint8Array, signal: AbortSignal): Promise<C>
}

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
