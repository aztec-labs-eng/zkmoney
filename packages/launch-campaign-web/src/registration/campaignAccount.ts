/**
 * The campaign account: a passkey-backed identity that replaces X sign-in (registration-fee.md
 * Motivation — X does not work well on mobile web, blocks non-underscore-hostile names, and turns
 * away privacy-minded users). Selecting it produces the signer `reserveName` uses to call the claim
 * server and the key this app's own session is signed in with (better-auth's `siwe` plugin, over a
 * locally-held secp256k1 key rather than an injected wallet).
 *
 * The passkey rules are the wallet's, run from `@obsidion/passkey-web`: which device may answer a
 * ceremony, which PRF slot becomes the master key, the backup and provider gates. "Create account"
 * mints a passkey and binds to the route's slot. "Use your passkey" asserts a discoverable one and
 * derives a candidate key per PRF slot the provider answered; the campaign then asks its own
 * admission record about each candidate and signs in as the one it already knows. No candidate
 * known is a refusal, never a fresh identity: a wallet-created passkey that never signed up here
 * cannot enter until the campaign gains a Registry anchor.
 *
 * The MSK stays in memory. Storage holds RP-scoped public hints and a session marker.
 * The hand-off (`walletHandoff.ts`) seals the candidates for the wallet tab.
 */

import { rememberCampaignSession } from "./campaignSession"
import { PASSKEY_RP_NAME } from "@obsidion/core/constants"
import { INVITE_CODE_HEADER } from "../../lib/invite/constants"
import { inviteArrivalCode } from "../lib/inviteArrival"
import {
  AmbiguousPasskeyError,
  BrowserPasskeyCeremony,
  CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID,
  DEFAULT_CEREMONY_TIMING,
  NoWalletForPasskeyError,
  bytesToHex,
  candidatesFrom,
  currentDevicePosture,
  currentMisreportsCrossDevice,
  currentTrustsAttachmentLabel,
  currentUserAgentInfoSoon,
  deriveMskHexFromPrf,
  recordPasskeyEnvironment,
  runPasskeyAssertion,
  runPasskeyCreation,
  selectWebPasskeyRpId,
  type DevicePosture,
  type PasskeyCeremony,
  // The WebAuthn UI hint, not this app's hand-off hint below.
  type PasskeyHint as WebAuthnHint,
  type PasskeyRequestScope,
  type PrfSlot,
  type UserAgentInfo,
} from "@obsidion/passkey-web"
import type { NameClaimResponse } from "@obsidion/core/types"
import type { Hex } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import { PASSKEY_ENVIRONMENT_KEY } from "../lib/passkeyEnvironmentKey"
import { passkeyTelemetry } from "../lib/passkeyTelemetry"
import { lookupAdmission } from "./admissionLookup"
import { composeWireNameHash, deriveCampaignBootstrapKey } from "./campaignKeys"
import type { PasskeyHint } from "./handoff"
import { buildSiweMessage, CAMPAIGN_SIWE_CHAIN_ID, siweDomain } from "./siweMessage"
import {
  fetchReservationOwner,
  isNameBlocked,
  isNameReserved,
  isRateLimited,
  isTransientConflict,
  recoverReservation,
  reserveName as reserveNameOnAccountService,
} from "./accountServiceClient"

/** Public material of the passkey this origin last used; a hand-off hint, never a create/assert
 * decision (see `IdentityEntry`). */
const PASSKEY_HINT_KEY = "lcw.passkey-hint"

export function rpId(): string {
  return selectWebPasskeyRpId(import.meta.env)
}

export interface CampaignIdentity {
  address: string
  /** Signer over the account-service's request preimage (`sign`, raw) and the SIWE message
   * (`signMessage`, EIP-191) alike. */
  bootstrap: Pick<PrivateKeyAccount, "address" | "sign" | "signMessage">
  passkey: PasskeyHint
  /** The master-key candidates the ceremony derived, by PRF slot, as the wallet's bridge takes them. */
  candidates: { first?: Hex; second?: Hex }
  /** The slot `address` was derived from. */
  slot: PrfSlot
  /** When the ceremony ran, epoch ms: the wallet bounds the hand-off material's age from it. */
  derivedAt: number
}

function storedPasskeyHint(): PasskeyHint | null {
  try {
    const raw = localStorage.getItem(PASSKEY_HINT_KEY)
    if (!raw) return null
    const stored = JSON.parse(raw) as { rpId?: string; hint?: PasskeyHint }
    if (stored.rpId !== rpId()) {
      localStorage.removeItem(PASSKEY_HINT_KEY)
      return null
    }
    return stored.hint ?? null
  } catch {
    return null
  }
}

function storePasskeyHint(hint: PasskeyHint): void {
  try {
    localStorage.setItem(PASSKEY_HINT_KEY, JSON.stringify({ rpId: rpId(), hint }))
  } catch {
    // Best-effort: the wallet falls back to recovering the key itself.
  }
}

/** The passkey to name in the wallet hand-off: this page's, else the one this origin last saw. */
export function passkeyHandoffHint(): PasskeyHint | null {
  return cached?.passkey ?? storedPasskeyHint()
}

let cached: CampaignIdentity | undefined
let ceremony: PasskeyCeremony = passkeyTelemetry.wrap(
  new BrowserPasskeyCeremony(DEFAULT_CEREMONY_TIMING, passkeyTelemetry.requestHook),
)
let posture: () => DevicePosture = currentDevicePosture
let misreportsCrossDevice: () => boolean = currentMisreportsCrossDevice
let trustsAttachmentLabel: () => boolean = currentTrustsAttachmentLabel
let userAgent: () => Promise<UserAgentInfo> = currentUserAgentInfoSoon
/**
 * Chromium's virtual authenticator, admitted on top of the measured providers by an e2e or staging
 * preview build so a headless drive can create passkeys. A prod build refuses the flag: it widens
 * the gate on the key a funded wallet derives.
 */
function virtualAuthenticatorsAdmitted(): readonly string[] | undefined {
  if (import.meta.env.VITE_E2E_VIRTUAL_AUTHENTICATORS !== "true") return undefined
  if (import.meta.env.VITE_CAMPAIGN_ENV === "prod") {
    throw new Error(
      "VITE_E2E_VIRTUAL_AUTHENTICATORS widens the passkey provider allowlist — not valid on prod",
    )
  }
  return [CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID]
}
let extraProviders: readonly string[] | undefined

/** The identity this page selected, if it has: a reloaded page has none. */
export function currentCampaignIdentity(): CampaignIdentity | undefined {
  return cached
}

/** Test-only seams: a fake ceremony instead of `navigator.credentials`, wrapped by the tracker like
 * the real one, a fixed posture, fixed answers on the browser's labeling and a fixed user agent
 * instead of the live ones, and provider ids admitted on top of the measured set. */
export function __setCeremonyForTests(fake: PasskeyCeremony): void {
  ceremony = passkeyTelemetry.wrap(fake)
  cached = undefined
}

export function __setPostureForTests(fixed: DevicePosture | undefined): void {
  posture = fixed ? () => fixed : currentDevicePosture
}

export function __setMisreportsCrossDeviceForTests(fixed: boolean | undefined): void {
  misreportsCrossDevice = fixed === undefined ? currentMisreportsCrossDevice : () => fixed
}

export function __setTrustsAttachmentLabelForTests(fixed: boolean | undefined): void {
  trustsAttachmentLabel = fixed === undefined ? currentTrustsAttachmentLabel : () => fixed
}

export function __setUserAgentForTests(fixed: (() => Promise<UserAgentInfo>) | undefined): void {
  userAgent = fixed ?? currentUserAgentInfoSoon
}

export function __setExtraProvidersForTests(list?: readonly string[]): void {
  extraProviders = list
}

/** "create" mints a new passkey; "passkey" asserts an existing one the OS sheet lets the user pick. */
export type IdentityEntry = "create" | "passkey"

const freshChallenge = () => crypto.getRandomValues(new Uint8Array(32))

function deriveCandidates(prf: { first?: Uint8Array; second?: Uint8Array }) {
  const candidates: CampaignIdentity["candidates"] = {}
  if (prf.first) candidates.first = deriveMskHexFromPrf(prf.first)
  if (prf.second) candidates.second = deriveMskHexFromPrf(prf.second)
  return candidates
}

function identityFrom(
  candidates: CampaignIdentity["candidates"],
  slot: PrfSlot,
  passkey: PasskeyHint,
): CampaignIdentity {
  const bootstrap = deriveCampaignBootstrapKey(candidates[slot]!)
  return { address: bootstrap.address, bootstrap, passkey, candidates, slot, derivedAt: Date.now() }
}

async function createIdentity(
  handle: string,
  device: DevicePosture,
  asking: PasskeyCeremony,
  laptopHints?: readonly WebAuthnHint[],
  signal?: AbortSignal,
): Promise<CampaignIdentity> {
  const claims = await userAgent()
  // A caller gone during the read sends no request.
  signal?.throwIfAborted()
  const creation = await runPasskeyCreation(asking, {
    posture: device,
    laptopHints,
    userAgent: claims,
    ...(signal ? { signal } : {}),
    rpId: rpId(),
    rpName: PASSKEY_RP_NAME,
    // The passkey's display name, as the wallet names its own: the tag it will register.
    userName: handle,
    extraProviders: extraProviders ?? virtualAuthenticatorsAdmitted(),
    misreportsCrossDevice: misreportsCrossDevice(),
    attachmentLabelTrusted: trustsAttachmentLabel(),
    challengeForChained: freshChallenge,
    observe: ({ phase, result }) => {
      if (phase !== "created") return
      void recordPasskeyEnvironment(
        {
          aaguid: result.aaguid,
          created: { attachment: result.authenticatorAttachment, transports: result.transports },
          posture: device,
        },
        PASSKEY_ENVIRONMENT_KEY,
      )
    },
  })
  // Every slot the ceremony returned rides to the wallet; the route's slot is the account.
  const candidates = deriveCandidates(candidatesFrom(creation.chained ?? creation.created))
  candidates[creation.slot] = deriveMskHexFromPrf(creation.prfOutput)
  const transports = creation.created.transports
  const passkey: PasskeyHint = {
    credentialId: creation.created.credentialId,
    pubkeyHex: bytesToHex(creation.created.pubkey),
    ...(transports?.length ? { transports } : {}),
  }
  return identityFrom(candidates, creation.slot, passkey)
}

/**
 * A sign-in names no route. The browser's own chooser lists every passkey it can reach — this
 * computer's copy, which a password manager's extension answers for, a phone over QR, a security
 * key — so a laptop admits its local copy and a `platform` answer passes the route check.
 */
async function assertIdentity(
  device: DevicePosture,
  asking: PasskeyCeremony,
  signal?: AbortSignal,
): Promise<CampaignIdentity> {
  const assertion = await runPasskeyAssertion(asking, {
    posture: device,
    ...(signal ? { signal } : {}),
    localAllowed: device === "laptop",
    misreportsCrossDevice: misreportsCrossDevice(),
    rpId: rpId(),
    challenge: freshChallenge(),
    observe: () => void recordPasskeyEnvironment({ posture: device }, PASSKEY_ENVIRONMENT_KEY),
  })
  const candidates = deriveCandidates(candidatesFrom(assertion))
  const slots = (["first", "second"] as const).filter((slot) => candidates[slot])
  // One question per candidate, every answer in before anything is decided: an unavailable one
  // aborts the sign-in with nothing cached, stored or reserved.
  const verdicts = await Promise.all(
    slots.map(async (slot) => ({
      slot,
      verdict: await lookupAdmission(deriveCampaignBootstrapKey(candidates[slot]!)),
    })),
  )
  const known = verdicts.filter(({ verdict }) => verdict === "known")
  if (known.length === 0) throw new NoWalletForPasskeyError()
  if (known.length > 1) throw new AmbiguousPasskeyError()
  // An assertion carries no public key and no transports; reuse what was recorded if this is the
  // passkey we made.
  const stored = storedPasskeyHint()
  const made = stored?.credentialId === assertion.credentialId ? stored : undefined
  const passkey: PasskeyHint = {
    credentialId: assertion.credentialId,
    ...(made?.pubkeyHex ? { pubkeyHex: made.pubkeyHex } : {}),
    ...(made?.transports ? { transports: made.transports } : {}),
  }
  return identityFrom(candidates, known[0]!.slot, passkey)
}

/**
 * Run the ceremony `entry` names and make its identity the page's. Always a fresh ceremony: an
 * explicit click may pick a different passkey than the last one, so nothing cached is reused, and
 * a failed selection leaves no identity behind.
 */
export async function selectCampaignIdentity(
  entry: IdentityEntry,
  handle: string,
  /** The route a laptop sign-up picked on the steps sheet; it opens the browser's sheet on that
   *  device. A sign-in takes none. */
  laptopHints?: readonly WebAuthnHint[],
  /** The attempt this runs as, so its requests are reported as that attempt's. */
  own?: PasskeyRequestScope,
  /** Ended when the caller's screen is gone: the browser's sheet closes and nothing is published. */
  signal?: AbortSignal,
): Promise<CampaignIdentity> {
  cached = undefined
  const device = posture()
  const asking = own ? own(ceremony) : ceremony
  const identity =
    entry === "create"
      ? await createIdentity(handle, device, asking, laptopHints, signal)
      : await assertIdentity(device, asking, signal)
  signal?.throwIfAborted()
  storePasskeyHint(identity.passkey)
  cached = identity
  return identity
}

function requireIdentity(): CampaignIdentity {
  if (!cached) throw new Error("No passkey identity has been selected on this page")
  return cached
}

/**
 * Signs `identity` into this app's own session via better-auth's `siwe` plugin, replacing whatever
 * session the shared cookie held: another tab can move it and the server can revoke it, and the
 * reservation's signature and the session's user must belong to the same key.
 */
async function signIn(identity: CampaignIdentity): Promise<void> {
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

  const arrival = inviteArrivalCode()
  const verifyRes = await fetch("/api/auth/siwe/verify", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(arrival ? { [INVITE_CODE_HEADER]: arrival } : {}),
    },
    body: JSON.stringify({
      message,
      signature,
      walletAddress: identity.address,
      chainId: CAMPAIGN_SIWE_CHAIN_ID,
    }),
  })
  if (!verifyRes.ok) throw new Error(`sign-in failed: ${verifyRes.status}`)
  rememberCampaignSession()
}

export type ReserveOutcome =
  | { kind: "reserved"; claim: NameClaimResponse }
  | { kind: "blocked" }
  | { kind: "taken" }
  | { kind: "retry"; retryAfterSec?: number }

/**
 * Reserve `handle` (bare tag, e.g. "alice") through the claim server as the selected identity,
 * signing it in first. The `userAddress` bound to the claim is the OxideAccount the wallet will
 * register with, predicted by the claim server from this identity's bootstrap EOA
 * (`/api/registration/account`), so the wallet's own `/domain/sign` on the same keyId replays this
 * claim instead of conflicting with it. `ensDomain` is the wire domain the wallet will register
 * against (matches its own `oxideEnvTuple.ensDomain`).
 */
export async function reserveName(handle: string, ensDomain: string): Promise<ReserveOutcome> {
  const identity = requireIdentity()
  await signIn(identity)
  const nameHash = composeWireNameHash(handle, ensDomain)
  try {
    const userAddress = await fetchReservationOwner(identity.bootstrap.address)
    const claim = await reserveNameOnAccountService(
      identity.bootstrap,
      nameHash,
      userAddress,
      handle,
    )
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

/** The signed-in user as `get-session` shapes it. */
export interface SessionUser {
  id: string
  name: string
  image: string | null
  handle: string | null
  inviteCountGeneral: number
  inviteCountShareOnX: number
  /** The tag registers free. Resolved server-side by the session. */
  tagEarned: boolean
}

/**
 * Confirm the reserved `handle` on the selected identity's user, which the reserve proxy bound on
 * the claim server's 200. Signs in first so the cookie is this key's; the write still names the key,
 * and the server refuses (409) a session another tab moved in between or a handle that is not the
 * one it reserved. Returns the user the server bound, so the caller never re-reads a session that
 * may have moved again.
 */
export async function completeReservation(handle: string): Promise<SessionUser | undefined> {
  const identity = requireIdentity()
  await signIn(identity)
  const save = () =>
    fetch("/api/auth/update-user", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ handle, bootstrapAddress: identity.address }),
    })
  let res = await save()
  // A 409 may be a reservation the campaign failed to record on the claim server's 200: the claim
  // server's ledger restores it, and the write runs once more.
  if (res.status === 409 && (await recoverReservation(identity.bootstrap, handle)))
    res = await save()
  if (res.status === 409) {
    const refusal = (await res.json().catch(() => null)) as { statusMessage?: unknown } | null
    const why =
      typeof refusal?.statusMessage === "string" ? refusal.statusMessage : "The session changed"
    throw new Error(`${why} while saving the name. Try again.`)
  }
  if (!res.ok) throw new Error(`could not save the name (${res.status})`)
  // The name is saved by the time this answers; whether the answer carries the updated user is the
  // endpoint's business, and the caller names the reservation itself when it does not.
  const { user } = (await res.json()) as { user?: SessionUser }
  return user
}
