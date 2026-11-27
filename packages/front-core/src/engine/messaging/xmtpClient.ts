import type { ErrorCode } from "@obsidion/core/errors"
import { bestEffort, WalletError } from "../errors"
import { within } from "../runtime/runtime"
import { service, type Backoff, type Service, type ServiceState } from "../runtime/service"
import type { ReadonlyStore } from "../store/store"

/** Where messaging stands, as the messaging banner and the send paths read it. */
export type XmtpState = "off" | "starting" | "ready" | "unsupported" | "error"

/** The code per unusable messaging state. The banner renders its copy; send paths throw it. */
export const XMTP_STATE_CODE = {
  unsupported: "messaging.unsupported",
  error: "messaging.failed",
} as const satisfies Partial<Record<XmtpState, ErrorCode>>

export function xmtpUnavailableCode(state: XmtpState): ErrorCode {
  return (XMTP_STATE_CODE as Partial<Record<XmtpState, ErrorCode>>)[state] ?? "messaging.starting"
}

/** Bound on building the client: past it the build fails, and backs off. */
export const XMTP_CREATE_CLIENT_TIMEOUT_MS = 60_000

const RETRY: Backoff = { baseMs: 5_000, maxMs: 300_000 }

export interface XmtpClientHandle {
  close(): void | Promise<void>
}

export interface XmtpClientDeps<C extends XmtpClientHandle> {
  /** Builds only while true, such as once the account's first balance is read. Always by default. */
  when?: ReadonlyStore<boolean>
  /** The shared `deriveKeyFromSecret(msk, "xmtp-store")` key. Must yield 32 bytes. */
  deriveDbKey(): Promise<Uint8Array>
  /** `signal` fires once the build times out, fails or is given up: start no further SDK work. */
  createClient(dbEncryptionKey: Uint8Array, signal: AbortSignal): Promise<C>
}

/**
 * The account's XMTP client while messaging may run: built once `when` holds, closed when it stops
 * holding or the service closes (a lock or a sign-out), bounded while it builds, and built again
 * after a failure on the service's backoff. The wallet runs in one page, so one client.
 */
export function openXmtpClient<C extends XmtpClientHandle>({
  when,
  deriveDbKey,
  createClient,
}: XmtpClientDeps<C>): Service<C> {
  return service(
    "xmtpClient",
    { from: [], ...(when && { when }), retry: RETRY, dispose: (client) => client.close() },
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
        throw err
      } finally {
        signal.removeEventListener("abort", giveUp)
      }
    },
  )
}

/** Where messaging stands: off until it may run, then wherever its client's build is. */
export function xmtpState(client: ServiceState<unknown>, on: boolean): XmtpState {
  if (!on) return "off"
  if (client.status === "ready") return "ready"
  return client.status === "failed" ? "error" : "starting"
}
