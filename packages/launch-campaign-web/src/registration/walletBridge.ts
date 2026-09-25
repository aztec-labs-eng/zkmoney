/**
 * The hand-off bridge: a hidden frame of the wallet origin's `/bridge.html`, mounted while the
 * user reads the completion screen, that the hand-off click posts the page's key material into
 * before opening the wallet. The wallet then enters without a second passkey prompt. Everything
 * here fails open: no cached identity, a frame that has not loaded, or a passkey with no public key
 * posts nothing, and the wallet opens as it always has. The ack is never awaited.
 */

import { currentCampaignIdentity, rpId, type CampaignIdentity } from "./campaignAccount"
import {
  BRIDGE_VERSION,
  MATERIAL_TYPE,
  isBridgeAck,
  type BridgeMessage,
} from "@obsidion/passkey-web"
import { walletHandoffUrl, walletOrigin } from "./handoff"

const BRIDGE_PATH = "/bridge.html"

/** The DOM the bridge needs, so tests stand fakes in. */
export type BridgeHost = {
  createFrame: () => HTMLIFrameElement
  mount: (frame: HTMLIFrameElement) => void
  addMessageListener: (listener: (event: MessageEvent) => void) => void
  open: (url: string) => void
}

type Frame = {
  element: HTMLIFrameElement
  /** The wallet origin the frame was mounted for: the only target a post may name. */
  origin: string
  loaded: boolean
  /** The nonce of the last post, until its ack arrives. */
  pending?: string
  /** An ack matched the last post. */
  acked: boolean
  /** A post asked for before the frame had loaded; sent the moment it does. */
  queued?: CampaignIdentity
  /** A hand-off waiting on the ack before it leaves the page. */
  onAck?: () => void
}

/** How long a hand-off waits for the wallet's ack before leaving without it. */
export const HANDOFF_ACK_WAIT_MS = 2_000

let frame: Frame | undefined

const browserHost = (): BridgeHost => ({
  createFrame: () => document.createElement("iframe"),
  mount: (element) => document.body.appendChild(element),
  addMessageListener: (listener) => window.addEventListener("message", listener),
  open: (url) => window.location.assign(url),
})

/**
 * Mount the frame once per page, and only when this page derived an identity: a reloaded screen
 * holds no key and mounts nothing.
 */
export function mountWalletBridge(host: BridgeHost = browserHost()): void {
  if (frame || !currentCampaignIdentity()) return
  let origin: string
  try {
    origin = walletOrigin()
  } catch {
    // A wallet URL the bridge may not post to (not a URL, plain http, opaque): the screens must
    // still render, and the deep link keeps working as it did.
    return
  }
  const element = host.createFrame()
  element.src = `${origin}${BRIDGE_PATH}`
  element.hidden = true
  element.tabIndex = -1
  element.setAttribute("aria-hidden", "true")
  const state: Frame = { element, origin, loaded: false, acked: false }
  element.addEventListener("load", () => {
    state.loaded = true
    // The click can come before the frame does. The wallet tab waits for the write, so a post
    // that follows the load by a moment still lands in time.
    const queued = state.queued
    state.queued = undefined
    if (queued) postToWalletBridge(queued)
  })
  host.addMessageListener((event) => {
    if (event.origin !== origin || event.source !== element.contentWindow) return
    if (!isBridgeAck(event.data) || event.data.nonce !== state.pending) return
    state.pending = undefined
    state.acked = true
    state.onAck?.()
  })
  host.mount(element)
  frame = state
}

/** Post the identity's material to the loaded frame. False when nothing could be posted. */
function postToWalletBridge(identity: CampaignIdentity): boolean {
  if (!frame || !identity.passkey.pubkeyHex) return false
  if (!frame.loaded) {
    frame.queued = identity
    return false
  }
  const target = frame.element.contentWindow
  if (!target) return false
  const message: BridgeMessage = {
    v: BRIDGE_VERSION,
    type: MATERIAL_TYPE,
    nonce: crypto.randomUUID(),
    derivedAt: identity.derivedAt,
    rpId: rpId(),
    credentialId: identity.passkey.credentialId,
    pubkeyHex: identity.passkey.pubkeyHex,
    candidates: identity.candidates,
    slot: identity.slot,
    ...(identity.passkey.transports ? { transports: identity.passkey.transports } : {}),
  }
  frame.pending = message.nonce
  frame.acked = false
  target.postMessage(message, frame.origin)
  return true
}

/**
 * Resolves once the wallet acknowledged the last post, or at the deadline. A frame still loading
 * posts its queued material on load, so the wait covers the load too.
 */
function awaitAck(waitMs: number): Promise<void> {
  return new Promise((resolve) => {
    const state = frame
    if (!state || state.acked || (!state.pending && !state.queued)) return resolve()
    const done = () => {
      clearTimeout(timer)
      if (state.onAck === done) state.onAck = undefined
      resolve()
    }
    const timer = setTimeout(done, waitMs)
    state.onAck = done
  })
}

/**
 * The hand-off: post the key material if it can be, wait for the wallet's ack so the write is in
 * storage before this page goes, then leave for the wallet in this tab. A post that throws, a
 * frame that never answers, or a page that derived no key still leaves, and the wallet asks for
 * the passkey itself.
 */
export async function openWalletHandoff(
  handle: string,
  tagEarned = false,
  host: BridgeHost = browserHost(),
  waitMs = HANDOFF_ACK_WAIT_MS,
): Promise<void> {
  const url = walletHandoffUrl(handle, tagEarned)
  try {
    const identity = currentCampaignIdentity()
    if (identity) {
      mountWalletBridge(host)
      postToWalletBridge(identity)
      await awaitAck(waitMs)
    }
  } catch {
    // The bridge is an optimisation: nothing it does may keep the wallet from opening.
  }
  host.open(url)
}

/** Test-only seams: forget the mounted frame, read whether the wallet acknowledged the last post. */
export function __resetWalletBridgeForTests(): void {
  frame = undefined
}

export function __walletBridgeAckedForTests(): boolean {
  return frame?.acked ?? false
}
