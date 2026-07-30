/**
 * KTD-3: one visible tab owns the XMTP client. The browser-sdk's OPFS VFS supports a single
 * connection, so the client is constructed only while holding the `xmtp-client` Web Lock AND
 * visible. The leader closes the client and releases on hide; a visible non-leader keeps a pending
 * lock request and auto-promotes when the leader releases. A hidden non-leader withdraws its
 * request so a background tab can never be promoted.
 */

import type { IXmtpSender } from "@obsidion/front-core"

export type XmtpUiState = "off" | "leader" | "another-tab" | "unsupported"

export const XMTP_LOCK_NAME = "xmtp-client"

// ── Shared UI state (banner + screens read this; the lifecycle writes it) ────

let uiState: XmtpUiState = "off"
const uiListeners = new Set<() => void>()

export function getXmtpUiState(): XmtpUiState {
  return uiState
}

export function setXmtpUiState(next: XmtpUiState): void {
  if (uiState === next) return
  uiState = next
  for (const listener of [...uiListeners]) listener()
}

export function subscribeXmtpUiState(listener: () => void): () => void {
  uiListeners.add(listener)
  return () => uiListeners.delete(listener)
}

// ── Inbox catch-up state (KTD-10) ────────────────────────────────────────────
//
// "catching-up" from leader client construction until the first awaited full inbox drain after
// unlock completes; chat surfaces (U13) can show a catching-up treatment without blocking the UI.

export type XmtpInboxState = "idle" | "catching-up" | "ready"

let inboxState: XmtpInboxState = "idle"
const inboxListeners = new Set<() => void>()

export function getXmtpInboxState(): XmtpInboxState {
  return inboxState
}

export function setXmtpInboxState(next: XmtpInboxState): void {
  if (inboxState === next) return
  inboxState = next
  for (const listener of [...inboxListeners]) listener()
}

export function subscribeXmtpInboxState(listener: () => void): () => void {
  inboxListeners.add(listener)
  return () => inboxListeners.delete(listener)
}

// ── Live leader sender ───────────────────────────────────────────────────────
//
// UI-initiated sends (request announce / decline signal) go through the leader tab's client. Null
// while this tab is not the leader — callers treat that as "delivery unavailable" and keep their
// local write (delivery is best-effort, mirroring mobile).

let xmtpSender: IXmtpSender | null = null

export function setXmtpSender(next: IXmtpSender | null): void {
  xmtpSender = next
}

export function getXmtpSender(): IXmtpSender | null {
  return xmtpSender
}

// ── Capability probe ─────────────────────────────────────────────────────────

/** Can this browser run the client at all (Worker + WASM + OPFS + Web Locks)? Fails closed. */
export function messagingCapability(): "ok" | "unsupported" {
  const ok =
    typeof Worker === "function" &&
    typeof WebAssembly === "object" &&
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function" &&
    typeof navigator.locks?.request === "function"
  return ok ? "ok" : "unsupported"
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

export interface XmtpClientHandle {
  close(): void | Promise<void>
}

/** Structural subset of `LockManager` so tests inject a fake. */
export interface XmtpLockManager {
  request(
    name: string,
    options: { signal?: AbortSignal },
    callback: (lock: unknown) => Promise<void>,
  ): Promise<void>
}

export interface XmtpLifecycleDeps {
  locks: XmtpLockManager
  isVisible(): boolean
  /** Subscribe to visibility changes; returns unsubscribe. */
  onVisibilityChange(listener: () => void): () => void
  /** The shared `deriveKeyFromSecret(msk, "xmtp-store")` key. Must yield 32 bytes. */
  deriveDbKey(): Promise<Uint8Array>
  createClient(dbEncryptionKey: Uint8Array): Promise<XmtpClientHandle>
  onState?(state: XmtpUiState): void
  log?(message: string, ...args: unknown[]): void
}

export class XmtpLifecycle {
  private stopped = false
  private unsupported = false
  private requesting = false
  private client: XmtpClientHandle | null = null
  private abort: AbortController | null = null
  private releaseHold: (() => void) | null = null
  private unsubscribeVisibility: (() => void) | null = null

  constructor(private readonly deps: XmtpLifecycleDeps) {}

  start(): void {
    this.unsubscribeVisibility = this.deps.onVisibilityChange(() => this.onVisibility())
    this.onVisibility()
  }

  /** Wallet lock / logout / unmount: close the client, release the lock, go dark. */
  stop(): void {
    this.stopped = true
    this.unsubscribeVisibility?.()
    this.unsubscribeVisibility = null
    this.releaseHold?.()
    this.abort?.abort()
    this.abort = null
    this.setState("off")
  }

  private onVisibility(): void {
    if (this.stopped || this.unsupported) return
    if (this.deps.isVisible()) {
      void this.acquire()
    } else {
      // Leader: close + release. Waiter: withdraw the pending request.
      this.releaseHold?.()
      this.abort?.abort()
      this.abort = null
    }
  }

  private async acquire(): Promise<void> {
    if (this.requesting || this.client) return
    this.requesting = true
    const abort = new AbortController()
    this.abort = abort
    // Pending grant means another tab is leader.
    this.setState("another-tab")
    try {
      await this.deps.locks.request(XMTP_LOCK_NAME, { signal: abort.signal }, () => this.lead())
    } catch {
      // AbortError — request withdrawn (hidden / stopped).
    } finally {
      this.requesting = false
      if (this.abort === abort) this.abort = null
    }
  }

  /** Runs while holding the lock; returning releases it. */
  private async lead(): Promise<void> {
    if (this.stopped || !this.deps.isVisible()) return
    try {
      const key = await this.deps.deriveDbKey()
      if (key.length !== 32) throw new Error(`xmtp db key must be 32 bytes, got ${key.length}`)
      this.client = await this.deps.createClient(key)
    } catch (err) {
      this.deps.log?.("[XmtpLifecycle] client construction failed", err)
      this.unsupported = true
      this.setState("unsupported")
      return
    }
    if (this.stopped || !this.deps.isVisible()) {
      await this.closeClient()
      return
    }
    this.setState("leader")
    await new Promise<void>((resolve) => {
      this.releaseHold = resolve
    })
    this.releaseHold = null
    await this.closeClient()
    if (!this.stopped && !this.unsupported) this.setState("another-tab")
  }

  private async closeClient(): Promise<void> {
    const client = this.client
    this.client = null
    if (!client) return
    try {
      await client.close()
    } catch (err) {
      this.deps.log?.("[XmtpLifecycle] client close failed", err)
    }
  }

  private setState(state: XmtpUiState): void {
    this.deps.onState?.(state)
  }
}
