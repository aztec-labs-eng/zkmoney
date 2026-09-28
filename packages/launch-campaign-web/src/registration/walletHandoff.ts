/**
 * The hand-off click (`@obsidion/passkey-web` `sealed.ts`): the material this page derived rides
 * the wallet URL's fragment, encrypted; the key, a cookie on the domain this host shares with the
 * wallet. Everything here fails open: no identity, no WebCrypto, no shared domain or a click
 * before the seal lands opens the plain deep link, and the wallet runs the ceremony.
 */

import {
  BRIDGE_VERSION,
  HANDOFF_FRAGMENT_PARAM,
  MATERIAL_TYPE,
  handoffCookie,
  sealHandoff,
  sharedCookieDomain,
  type BridgeMessage,
} from "@obsidion/passkey-web"
import type { ClaimDeparture, HandoffTransport, SignInScreen } from "../lib/metrics"
import { pingWalletHandoff } from "../lib/walletHandoffMetrics"
import { currentCampaignIdentity, rpId, type CampaignIdentity } from "./campaignAccount"
import { openWalletEnter, walletHandoffUrl, walletOrigin } from "./handoff"

/** Prepare encryption as the screen mounts so navigation remains synchronous. */
let sealed: { identity: CampaignIdentity; key: string; sealed: string } | undefined
/** The identity whose seal failed, so its clicks report why they went plain. */
let sealFailed: CampaignIdentity | undefined

function bridgeMessageFor(identity: CampaignIdentity, pubkeyHex: string): BridgeMessage {
  return {
    v: BRIDGE_VERSION,
    type: MATERIAL_TYPE,
    nonce: crypto.randomUUID(),
    derivedAt: identity.derivedAt,
    rpId: rpId(),
    credentialId: identity.passkey.credentialId,
    pubkeyHex,
    candidates: identity.candidates,
    slot: identity.slot,
    ...(identity.passkey.transports ? { transports: identity.passkey.transports } : {}),
  }
}

/** Seal this page's material, once per identity. A reloaded screen holds no key and seals nothing. */
export function prepareWalletHandoff(): Promise<void> {
  const identity = currentCampaignIdentity()
  const pubkeyHex = identity?.passkey.pubkeyHex
  if (!identity || !pubkeyHex || sealed?.identity === identity) return Promise.resolve()
  return sealHandoff(bridgeMessageFor(identity, pubkeyHex)).then(
    (result) => {
      sealed = { identity, ...result }
    },
    () => {
      // No WebCrypto: the wallet runs the ceremony.
      sealFailed = identity
    },
  )
}

/**
 * The link one departure opens and how it carries the material. The fragment never reaches a
 * server; the key never rides the URL. Writes this click's key cookie only when it seals.
 */
export function selectHandoffTransport(url: string): { url: string } & HandoffTransport {
  const identity = currentCampaignIdentity()
  if (!identity?.passkey.pubkeyHex) return { url, transport: "plain", plain_reason: "no_material" }
  const ready = sealed
  if (ready?.identity !== identity) {
    const reason = sealFailed === identity ? "seal_failed" : "seal_pending"
    return { url, transport: "plain", plain_reason: reason }
  }
  const domain = sharedCookieDomain(location.hostname, new URL(walletOrigin()).hostname)
  if (domain === null) return { url, transport: "plain", plain_reason: "no_shared_domain" }
  // A new ID on every click, even when reusing this identity's sealed material: overlapping
  // wallet tabs must not overwrite or consume one another's key.
  const id = crypto.randomUUID()
  document.cookie = handoffCookie(ready.key, domain, location.protocol === "https:", id)
  return { url: `${url}#${HANDOFF_FRAGMENT_PARAM}=${id}.${ready.sealed}`, transport: "sealed" }
}

/** Report the departure with the transport it took, then leave, all within the click. */
export function openWalletHandoff(
  handle: string,
  tagEarned: boolean,
  departure: ClaimDeparture,
  open: (url: string) => void = (url) => window.location.assign(url),
): void {
  const plain = walletHandoffUrl(handle, tagEarned)
  let selected: { url: string } & HandoffTransport
  try {
    selected = selectHandoffTransport(plain)
  } catch {
    // Nothing the seal does may keep the wallet from opening.
    selected = { url: plain, transport: "plain", plain_reason: "error" }
  }
  const { url, ...transport } = selected
  pingWalletHandoff({ ...departure, ...transport })
  open(url)
}

/** A Sign in click: the wallet's sign-in, which takes no material. */
export function openWalletSignIn(screen: SignInScreen, handle?: string): void {
  pingWalletHandoff({
    trigger: "click",
    account: "existing",
    screen,
    transport: "plain",
    plain_reason: "sign_in",
  })
  openWalletEnter(handle)
}

export function __resetWalletHandoffForTests(): void {
  sealed = undefined
  sealFailed = undefined
}
