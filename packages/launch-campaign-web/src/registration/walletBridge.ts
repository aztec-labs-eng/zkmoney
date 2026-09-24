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
}

let frame: Frame | undefined

const browserHost = (): BridgeHost => ({
  createFrame: () => document.createElement("iframe"),
  mount: (element) => document.body.appendChild(element),
  addMessageListener: (listener) => window.addEventListener("message", listener),
  open: (url) => void window.open(url, "_blank", "noopener"),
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
 * WebKit keys an embedded origin's storage on the top-level origin, so the frame's write lands in a
 * bucket the wallet tab never reads. The Storage Access API is how a page asks for the first-party
 * one; `requestStorageAccessFor` is the top-level form, which is what this page can offer, and a
 * same-site request (both hosts under one registrable domain) is granted without a prompt.
 *
 * Asked for during the hand-off tap, resolved after it: the wallet opens in a new tab, so this page
 * and its frame outlive the click and can post again once the grant lands. Everything here fails
 * open — no API, a refusal, or a throw leaves the behavior exactly as it was.
 */
function postAgainWithStorageAccess(identity: CampaignIdentity): void {
  const request = (
    document as Document & { requestStorageAccessFor?: (origin: string) => Promise<void> }
  ).requestStorageAccessFor
  const origin = walletOrigin()
  if (!request || !origin) return
  void request
    .call(document, origin)
    .then(() => postToWalletBridge(identity))
    .catch(() => {
      // Refused or unsupported: the ceremony in the wallet is the way through, as before.
    })
}

/**
 * The hand-off click: post the key material if it can be, then open the wallet, in that order and
 * in the same task, so the popup is never delayed by the bridge. A post that throws still opens.
 */
export function openWalletHandoff(
  handle: string,
  tagEarned = false,
  host: Pick<BridgeHost, "open"> = browserHost(),
): void {
  let identity: CampaignIdentity | undefined
  try {
    identity = currentCampaignIdentity()
    if (identity) postToWalletBridge(identity)
  } catch {
    // The bridge is an optimisation: nothing it does may keep the wallet from opening.
  } finally {
    host.open(walletHandoffUrl(handle, tagEarned))
  }
  // After the tab is open, so the popup is never delayed by a permission round trip.
  if (identity) {
    try {
      postAgainWithStorageAccess(identity)
    } catch {
      // As above: never let the bridge's optimisation surface as a failure.
    }
  }
}

/** Test-only seams: forget the mounted frame, read whether the wallet acknowledged the last post. */
export function __resetWalletBridgeForTests(): void {
  frame = undefined
}

export function __walletBridgeAckedForTests(): boolean {
  return frame?.acked ?? false
}
