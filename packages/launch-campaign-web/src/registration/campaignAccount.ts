/**
 * The campaign account: a passkey-backed identity that replaces X sign-in (registration-fee.md
 * Motivation — X does not work well on mobile web, blocks non-underscore-hostile names, and turns
 * away privacy-minded users). Creating it both signs the user into this app (via better-auth's
 * `siwe` plugin, over a locally-held secp256k1 key rather than an injected wallet) and produces the
 * signer `reserveName` uses to call the claim server.
 *
 * The MSK lives in memory only, mirroring the wallet's own "no at-rest MSK" model: a page reload
 * re-derives it from the passkey (one assertion) rather than persisting anything sensitive.
 * `localStorage` holds only the (non-secret) credential id, so a returning visit knows to assert
 * instead of create.
 */

import type { PrivateKeyAccount } from "viem/accounts"
import { BrowserPasskeyCeremony, type PasskeyCeremony } from "./passkeyCeremony"
import {
  MSK_PRF_SALT,
  composeWireNameHash,
  deriveCampaignBootstrapKey,
  deriveCampaignMsk,
} from "./campaignKeys"
import { buildSiweMessage, CAMPAIGN_SIWE_CHAIN_ID } from "./siweMessage"
import {
  isNameBlocked,
  isNameReserved,
  isRateLimited,
  isTransientConflict,
  reservationOwnerAddress,
  reserveName as reserveNameOnAccountService,
  type NameClaimResponse,
} from "./accountServiceClient"

const CREDENTIAL_ID_KEY = "lcw.campaign-credential-id"
const RP_NAME = "zk.money"

function rpId(): string {
  // Byte-for-byte the wallet's own rule (`VITE_PASSKEY_RP_ID ?? "localhost"`, web-wallet config/env).
  // The passkey MUST share the wallet's rpId so the wallet re-derives the same credential: "localhost"
  // in dev (rpId ignores the port, so a :3000 credential works on the wallet's :5173), and the
  // deployment sets VITE_PASSKEY_RP_ID="auth.zk.money" in prod (the same rpId the wallet uses via
  // WebAuthn related-origins) — NEVER window.location.hostname (the campaign subdomain), which would
  // bind the credential to a host the wallet can't assert against. Prod also needs campaign.zk.money
  // + wallet.zk.money in @obsidion/auth-web's /.well-known/webauthn related-origins list.
  return import.meta.env.VITE_PASSKEY_RP_ID || "localhost"
}

export interface CampaignIdentity {
  address: string
  /** Signer over the account-service's request preimage (`sign`, raw) and the SIWE message
   * (`signMessage`, EIP-191) alike. */
  bootstrap: Pick<PrivateKeyAccount, "address" | "sign" | "signMessage">
}

let cached: CampaignIdentity | undefined
let ceremony: PasskeyCeremony = new BrowserPasskeyCeremony()

/** Test-only seam: inject a fake ceremony instead of touching `navigator.credentials`. */
export function __setCeremonyForTests(fake: PasskeyCeremony): void {
  ceremony = fake
  cached = undefined
}

function storedCredentialId(): string | null {
  try {
    return localStorage.getItem(CREDENTIAL_ID_KEY)
  } catch {
    return null
  }
}

function storeCredentialId(id: string): void {
  try {
    localStorage.setItem(CREDENTIAL_ID_KEY, id)
  } catch {
    // Best-effort: a returning visit that can't read it back just creates a new passkey instead.
  }
}

/**
 * Create (first visit) or re-derive (returning visit, same device) the campaign identity. Does
 * NOT sign in to the app's own session — call `ensureSignedIn` for that.
 */
export async function ensureCampaignIdentity(): Promise<CampaignIdentity> {
  if (cached) return cached

  const existingCredentialId = storedCredentialId()
  let prfFirst: Uint8Array | undefined

  if (existingCredentialId) {
    const assertion = await ceremony.assert({
      rpId: rpId(),
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      credentialIds: [existingCredentialId],
      prfFirstSalt: MSK_PRF_SALT,
    })
    prfFirst = assertion.prfFirst
  } else {
    const created = await ceremony.create({
      rpId: rpId(),
      rpName: RP_NAME,
      userName: "zk.money waitlist",
      prfFirstSalt: MSK_PRF_SALT,
    })
    storeCredentialId(created.credentialId)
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
  cached = { address: bootstrap.address, bootstrap }
  return cached
}

/** Signs the campaign identity into this app's own session via better-auth's `siwe` plugin. */
export async function ensureSignedIn(): Promise<CampaignIdentity> {
  const identity = await ensureCampaignIdentity()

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
    domain: window.location.host,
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
 * The `userAddress` bound to the claim is this app's own bootstrap EOA, not a predicted OxideAccount
 * — see `accountServiceClient.reservationOwnerAddress`. `ensDomain` is the wire domain the wallet
 * will register against (matches its own `oxideEnvTuple.ensDomain`).
 */
export async function reserveName(handle: string, ensDomain: string): Promise<ReserveOutcome> {
  const identity = await ensureSignedIn()
  const nameHash = composeWireNameHash(handle, ensDomain)
  const userAddress = reservationOwnerAddress(identity.bootstrap)
  try {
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
