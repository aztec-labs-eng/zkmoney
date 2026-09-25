/**
 * The hand-off click (`@obsidion/passkey-web` `sealed.ts`): the material this page derived rides
 * the wallet URL's fragment, encrypted; the key, a cookie on this host that `handoff-key.html`
 * posts to the wallet tab. Everything here fails open: no identity, no WebCrypto or a click before
 * the seal lands opens the plain deep link, and the wallet runs the ceremony.
 */

import {
  BRIDGE_VERSION,
  HANDOFF_FRAGMENT_PARAM,
  MATERIAL_TYPE,
  handoffCookie,
  sealHandoff,
  type BridgeMessage,
} from "@obsidion/passkey-web"
import { currentCampaignIdentity, rpId, type CampaignIdentity } from "./campaignAccount"
import { walletHandoffUrl } from "./handoff"

/** The tap must open the tab synchronously, so the async seal runs as the screen mounts. */
let sealed: { identity: CampaignIdentity; key: string; sealed: string } | undefined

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
    },
  )
}

/** The fragment never reaches a server; the key cookie is readable by this host alone. */
export function withSealedMaterial(url: string): string {
  const ready = sealed
  const identity = currentCampaignIdentity()
  if (!identity || ready?.identity !== identity) return url
  document.cookie = handoffCookie(ready.key, location.protocol === "https:")
  return `${url}#${HANDOFF_FRAGMENT_PARAM}=${ready.sealed}`
}

export function openWalletHandoff(
  handle: string,
  tagEarned = false,
  open: (url: string) => void = (url) => void window.open(url, "_blank", "noopener"),
): void {
  let url = walletHandoffUrl(handle, tagEarned)
  try {
    url = withSealedMaterial(url)
  } catch {
    // Nothing the seal does may keep the wallet from opening.
  }
  open(url)
}

export function __resetWalletHandoffForTests(): void {
  sealed = undefined
}
