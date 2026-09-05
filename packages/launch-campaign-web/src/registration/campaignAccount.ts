/**
 * The campaign account: a passkey-backed identity that replaces X sign-in (registration-fee.md
 * Motivation — X does not work well on mobile web, blocks non-underscore-hostile names, and turns
 * away privacy-minded users). Creating it both signs the user into this app (via better-auth's
 * `siwe` plugin, over a locally-held secp256k1 key rather than an injected wallet) and produces the
 * signer `reserveName` uses to call the claim server.
 *
 * The MSK lives in memory only: nothing about the identity is persisted on this origin. The one
 * place it travels is the hand-off bridge (`walletBridge.ts`), which posts it into the wallet
 * origin's own frame on the user's hand-off click. Which ceremony runs is the user's explicit
 * choice, as in the wallet's onboarding: "Create account" always mints a new passkey, "Enter with
 * your passkey" asserts a discoverable one under the shared rpId (so a wallet-created passkey
 * enters too).
 */

import { PASSKEY_RP_NAME } from "@obsidion/core/constants"
import { bytesToHex, type Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import { BrowserPasskeyCeremony, type PasskeyCeremony } from "./passkeyCeremony"
import type { PasskeyHint } from "./handoff"
import {
  MSK_PRF_SALT,
  composeWireNameHash,
  deriveCampaignBootstrapKey,
  deriveCampaignMsk,
} from "./campaignKeys"
import { buildSiweMessage, CAMPAIGN_SIWE_CHAIN_ID, siweDomain } from "./siweMessage"
import {
  fetchReservationOwner,
  isNameBlocked,
  isNameReserved,
  isRateLimited,
  isTransientConflict,
  reserveName as reserveNameOnAccountService,
  type NameClaimResponse,
} from "./accountServiceClient"

/** Public material of the passkey this origin last used; a hand-off hint, never a create/assert
 * decision (see `IdentityEntry`). */
const PASSKEY_HINT_KEY = "lcw.passkey-hint"

export function rpId(): string {
  // Byte-for-byte the wallet's own rule (`VITE_PASSKEY_RP_ID ?? "localhost"`, web-wallet config/env).
  // The passkey MUST share the wallet's rpId so the wallet re-derives the same credential: "localhost"
  // in dev (rpId ignores the port, so a :3000 credential works on the wallet's :5173), and deploys
  // bake the wallet's value (staging: "staging.zk.money" via deploy-launch-campaign.yml's
  // STAGING_PASSKEY_RP_ID, kept equal to the wallet deploy's WEB_WALLET_PASSKEY_RP_ID — a registrable
  // suffix of both origins, so no related-origins document is involved). NEVER
  // window.location.hostname (the campaign subdomain), which would bind the credential to a host the
  // wallet can't assert against.
  return import.meta.env.VITE_PASSKEY_RP_ID ?? "localhost"
}

export interface CampaignIdentity {
  address: string
  /** Signer over the account-service's request preimage (`sign`, raw) and the SIWE message
   * (`signMessage`, EIP-191) alike. */
  bootstrap: Pick<PrivateKeyAccount, "address" | "sign" | "signMessage">
  passkey: PasskeyHint
  /** The master-key candidates this ceremony derived, by PRF slot, as the wallet's bridge takes
   * them. The campaign evaluates the first slot only. */
  candidates: { first?: Hex; second?: Hex }
  /** When the ceremony ran, epoch ms: the wallet bounds the hand-off material's age from it. */
  derivedAt: number
}

function storedPasskeyHint(): PasskeyHint | null {
  try {
    const raw = localStorage.getItem(PASSKEY_HINT_KEY)
    return raw ? (JSON.parse(raw) as PasskeyHint) : null
  } catch {
    return null
  }
}

function storePasskeyHint(hint: PasskeyHint): void {
  try {
    localStorage.setItem(PASSKEY_HINT_KEY, JSON.stringify(hint))
  } catch {
    // Best-effort: the wallet falls back to recovering the key itself.
  }
}

/** The passkey to name in the wallet hand-off: this page's, else the one this origin last saw. */
export function passkeyHandoffHint(): PasskeyHint | null {
  return cached?.passkey ?? storedPasskeyHint()
}

let cached: CampaignIdentity | undefined
let ceremony: PasskeyCeremony = new BrowserPasskeyCeremony()

/** The identity this page derived, if it has: a reloaded page has none. */
export function currentCampaignIdentity(): CampaignIdentity | undefined {
  return cached
}

/** Test-only seam: inject a fake ceremony instead of touching `navigator.credentials`. */
export function __setCeremonyForTests(fake: PasskeyCeremony): void {
  ceremony = fake
  cached = undefined
}

/** "create" mints a new passkey; "passkey" asserts an existing one the OS sheet lets the user pick. */
export type IdentityEntry = "create" | "passkey"

/**
 * Derive the campaign identity from a passkey. Does NOT sign in to the app's own session — call
 * `ensureSignedIn` for that. Cached for the page's lifetime, so one ceremony covers later calls.
 */
export async function ensureCampaignIdentity(
  entry: IdentityEntry,
  handle: string,
): Promise<CampaignIdentity> {
  if (cached) return cached

  let prfFirst: Uint8Array | undefined
  let passkey: PasskeyHint

  if (entry === "passkey") {
    const assertion = await ceremony.assert({
      rpId: rpId(),
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      prfFirstSalt: MSK_PRF_SALT,
    })
    prfFirst = assertion.prfFirst
    // An assertion carries no public key; reuse the one recorded if this is the passkey we made.
    const known = storedPasskeyHint()
    passkey = {
      credentialId: assertion.credentialId,
      ...(known?.credentialId === assertion.credentialId ? { pubkeyHex: known.pubkeyHex } : {}),
    }
  } else {
    const created = await ceremony.create({
      rpId: rpId(),
      rpName: PASSKEY_RP_NAME,
      // The passkey's display name, as the wallet names its own: the tag it will register.
      userName: handle,
      prfFirstSalt: MSK_PRF_SALT,
    })
    passkey = { credentialId: created.credentialId, pubkeyHex: bytesToHex(created.pubkey).slice(2) }
    prfFirst = created.prfFirst
    if (!prfFirst) {
      // Some authenticators (security keys) only return PRF on assertion, not create.
      const chained = await ceremony.assert({
        rpId: rpId(),
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        credentialIds: [created.credentialId],
        prfFirstSalt: MSK_PRF_SALT,
      })
      prfFirst = chained.prfFirst
    }
  }

  if (!prfFirst) {
    throw new Error(
      "This passkey provider returned no PRF output; a campaign account cannot be created. " +
        "Use a PRF-capable provider (iCloud Keychain, Google Password Manager, a YubiKey 5).",
    )
  }

  const msk = deriveCampaignMsk(prfFirst)
  const bootstrap = deriveCampaignBootstrapKey(msk)
  storePasskeyHint(passkey)
  cached = {
    address: bootstrap.address,
    bootstrap,
    passkey,
    candidates: { first: msk },
    derivedAt: Date.now(),
  }
  return cached
}

/** Signs the campaign identity into this app's own session via better-auth's `siwe` plugin. */
export async function ensureSignedIn(
  entry: IdentityEntry,
  handle: string,
): Promise<CampaignIdentity> {
  const identity = await ensureCampaignIdentity(entry, handle)

  const existing = await fetch("/api/auth/get-session", { headers: { accept: "application/json" } })
  if (existing.ok) {
    const session = await existing.json().catch(() => null)
    if (session) return identity
  }

  const nonceRes = await fetch("/api/auth/siwe/nonce", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ walletAddress: identity.address, chainId: CAMPAIGN_SIWE_CHAIN_ID }),
  })
  if (!nonceRes.ok) throw new Error(`sign-in failed: could not get a nonce (${nonceRes.status})`)
  const { nonce } = (await nonceRes.json()) as { nonce: string }

  const message = buildSiweMessage({
    domain: siweDomain(import.meta.env.VITE_SITE_ORIGIN, window.location.host),
    address: identity.address,
    uri: window.location.origin,
    chainId: CAMPAIGN_SIWE_CHAIN_ID,
    nonce,
  })
  const signature = await identity.bootstrap.signMessage({ message })

  const verifyRes = await fetch("/api/auth/siwe/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      message,
      signature,
      walletAddress: identity.address,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
    }),
  })
  if (!verifyRes.ok) throw new Error(`sign-in failed: ${verifyRes.status}`)
  return identity
}

export type ReserveOutcome =
  | { kind: "reserved"; claim: NameClaimResponse }
  | { kind: "blocked" }
  | { kind: "taken" }
  | { kind: "retry"; retryAfterSec?: number }

/**
 * Reserve `handle` (bare tag, e.g. "alice") through the claim server, signing in first if needed.
 * The `userAddress` bound to the claim is the OxideAccount the wallet will register with, predicted
 * by the claim server from this identity's bootstrap EOA (`/api/registration/account`), so the
 * wallet's own `/domain/sign` on the same keyId replays this claim instead of conflicting with it.
 * `ensDomain` is the wire domain the wallet will register against (matches its own
 * `oxideEnvTuple.ensDomain`).
 */
export async function reserveName(
  handle: string,
  ensDomain: string,
  entry: IdentityEntry,
): Promise<ReserveOutcome> {
  const identity = await ensureSignedIn(entry, handle)
  const nameHash = composeWireNameHash(handle, ensDomain)
  try {
    const userAddress = await fetchReservationOwner(identity.bootstrap.address)
    const claim = await reserveNameOnAccountService(identity.bootstrap, nameHash, userAddress)
    return { kind: "reserved", claim }
  } catch (err) {
    if (isNameBlocked(err)) return { kind: "blocked" }
    if (isNameReserved(err)) return { kind: "taken" }
    if (isTransientConflict(err) || isRateLimited(err)) {
      const retryAfterSec =
        err && typeof err === "object" && "retryAfterSec" in err
          ? (err as { retryAfterSec?: number }).retryAfterSec
          : undefined
      return { kind: "retry", retryAfterSec }
    }
    throw err
  }
}
