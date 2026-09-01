/**
 * Thin WebAuthn ceremony seam. `BrowserPasskeyCeremony` is the only module
 * that touches `navigator.credentials`; everything above it (the auth
 * service, signing, pubkey recovery) takes the interface so unit tests can
 * inject a fake and Playwright exercises the real one.
 */

/** WebAuthn present at all — absent on old or locked-down browsers. */
export const passkeysSupported = () =>
  typeof window !== "undefined" && typeof window.PublicKeyCredential !== "undefined"

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4)
  const bin = atob(padded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export type PasskeyCreateRequest = {
  rpId: string
  rpName: string
  userName: string
  /** PRF `eval.first` salt — the browser applies K(·) itself, yielding the canonical value. */
  prfFirstSalt: Uint8Array
}

export type PasskeyCreateResult = {
  credentialId: string // base64url
  pubkey: Uint8Array // 64 bytes, x||y
  prfFirst?: Uint8Array
  authenticatorAttachment?: "platform" | "cross-platform"
}

export type PasskeyAssertRequest = {
  rpId: string
  challenge: Uint8Array
  /** Constrain the OS sheet to these credentials (base64url ids). */
  credentialIds?: string[]
  prfFirstSalt?: Uint8Array
}

export type PasskeyAssertResult = {
  credentialId: string
  prfFirst?: Uint8Array
  /** ASN.1 DER ECDSA signature as returned by WebAuthn. */
  signatureDer: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}

export interface PasskeyCeremony {
  create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult>
  assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult>
}

/**
 * A browser tab holds exactly one WebAuthn request. Chromium (Chrome, Brave, Edge) rejects a second
 * `create()`/`get()` with "A request is already pending." while an earlier one is still held, and a
 * held request can outlive the promise that started it — the Linux Google-Password-Manager PIN
 * dialog and the macOS system passkey sheet both do it — which poisons every later ceremony until
 * the page reloads.
 *
 * `withTabSlot` is the tab's one-request discipline, in three parts:
 *
 *   - **Serialize.** Ceremonies queue instead of overlapping, so the app never asks the browser for
 *     a second request. Cutting in front of a live ceremony would throw away a sheet the user is
 *     part-way through.
 *   - **Evict.** A holder that outstays `handoffWaitMs` is wedged rather than slow: abort it, give
 *     its teardown a grace window, and take the tab.
 *   - **Retry.** Teardown is asynchronous and can outlast the grace window, so a "still pending"
 *     rejection is re-issued on a backoff before it reaches the caller.
 *
 * The slot lives on `globalThis` because the limit belongs to the tab, not to this module — a second
 * bundled copy of this file has to queue behind the same holder.
 */
type TabSlot = {
  /** Resolves when the ceremony holding the tab releases it. */
  turn: Promise<void>
  /** The holder, so a waiter can evict it. */
  active?: { controller: AbortController }
}

const TAB_SLOT_KEY = "__zkMoneyWebAuthnTabSlot"
const globalScope = globalThis as typeof globalThis & { [TAB_SLOT_KEY]?: TabSlot }

function tabSlot(): TabSlot {
  return (globalScope[TAB_SLOT_KEY] ??= { turn: Promise.resolve() })
}

const PENDING_REQUEST_RE = /request is already pending/i

/** Shown when the browser will not let go of an earlier request; only a reload clears that. */
const WEDGED_TAB_MESSAGE =
  "Your browser is still holding an earlier passkey request. Close any open passkey dialog, " +
  "reload this page, and try again."

export type CeremonyTiming = {
  /** How long the tab's holder may run before a waiter treats it as wedged and aborts it. */
  handoffWaitMs: number
  /** Grace for an aborted request's asynchronous teardown before the waiter proceeds regardless. */
  teardownWaitMs: number
  /** How long to wait for a hidden or unfocused document before issuing anyway. */
  focusWaitMs: number
  /** Backoff for re-issuing while the browser still reports a pending request. */
  pendingRetryDelaysMs: readonly number[]
}

export const DEFAULT_CEREMONY_TIMING: CeremonyTiming = {
  // A real ceremony is a human at a Touch ID sensor or a security key — minutes are plausible, so
  // eviction is deliberately slow. It only ever fires on a request that is already broken.
  handoffWaitMs: 90_000,
  teardownWaitMs: 1_500,
  focusWaitMs: 10_000,
  pendingRetryDelaysMs: [200, 500, 1_000, 2_000],
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Awaits `settled`; past `ms` runs `onDeadline` and hands back after `graceMs` rather than hanging. */
async function awaitWithDeadline(
  settled: Promise<void>,
  ms: number,
  onDeadline: () => void,
  graceMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const reached = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), ms)
  })
  try {
    const winner = await Promise.race([settled.then(() => "settled" as const), reached])
    if (winner === "settled") return
    onDeadline()
    await Promise.race([settled, sleep(graceMs)])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * A request issued against a hidden or unfocused document is one Chromium holds until the tab comes
 * back, occupying the tab slot the whole time — so a ceremony started behind the user's back (a
 * background publish, a poll) waits for the page instead of parking a request nobody can answer.
 */
async function awaitDocumentReady(waitMs: number): Promise<void> {
  if (typeof document === "undefined" || typeof window === "undefined") return
  const ready = () => document.visibilityState !== "hidden" && document.hasFocus()
  if (ready()) return
  await new Promise<void>((resolve) => {
    const done = () => {
      if (!ready()) return
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", done)
      window.removeEventListener("focus", done)
      resolve()
    }
    const timer = setTimeout(() => {
      document.removeEventListener("visibilitychange", done)
      window.removeEventListener("focus", done)
      resolve()
    }, waitMs)
    document.addEventListener("visibilitychange", done)
    window.addEventListener("focus", done)
  })
}

async function issueWithRetries<T>(
  request: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  delaysMs: readonly number[],
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request(signal)
    } catch (err) {
      // DOMException is not `instanceof Error` in every realm — match on the message.
      if (!PENDING_REQUEST_RE.test(String((err as { message?: unknown })?.message ?? err)))
        throw err
      if (attempt >= delaysMs.length) throw new Error(WEDGED_TAB_MESSAGE, { cause: err })
      await sleep(delaysMs[attempt]!)
      signal.throwIfAborted()
    }
  }
}

async function withTabSlot<T>(
  request: (signal: AbortSignal) => Promise<T>,
  timing: CeremonyTiming,
): Promise<T> {
  const slot = tabSlot()
  const turn = slot.turn
  let release!: () => void
  slot.turn = new Promise<void>((resolve) => (release = resolve))

  const controller = new AbortController()
  try {
    await awaitWithDeadline(
      turn,
      timing.handoffWaitMs,
      () =>
        slot.active?.controller.abort(
          new DOMException("evicted a wedged passkey request", "AbortError"),
        ),
      timing.teardownWaitMs,
    )
    await awaitDocumentReady(timing.focusWaitMs)
    slot.active = { controller }
    return await issueWithRetries(request, controller.signal, timing.pendingRetryDelaysMs)
  } finally {
    if (slot.active?.controller === controller) slot.active = undefined
    release()
  }
}

function decodePrf(results: unknown): Uint8Array | undefined {
  const first = (results as { first?: ArrayBuffer | Uint8Array } | undefined)?.first
  if (!first) return undefined
  const bytes = first instanceof Uint8Array ? first : new Uint8Array(first)
  return bytes.length ? bytes : undefined
}

/** SPKI (from `getPublicKey()`) → 64-byte x||y. P-256 SPKI ends with the 65-byte uncompressed point. */
function spkiToRawP256(spki: Uint8Array): Uint8Array {
  const point = spki.slice(-65)
  if (point.length !== 65 || point[0] !== 0x04) {
    throw new Error("Unexpected SPKI shape: cannot extract uncompressed P-256 point")
  }
  return point.slice(1)
}

export class BrowserPasskeyCeremony implements PasskeyCeremony {
  constructor(private readonly timing: CeremonyTiming = DEFAULT_CEREMONY_TIMING) {}

  async create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    const credential = (await withTabSlot(
      (signal) =>
        navigator.credentials.create({
          signal,
          publicKey: {
            rp: { id: request.rpId, name: request.rpName },
            // Random stable identifier; carries NO secret (the PRF only exists after create).
            user: {
              id: crypto.getRandomValues(new Uint8Array(32)),
              name: request.userName,
              displayName: request.userName,
            },
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            pubKeyCredParams: [
              { type: "public-key", alg: -7 }, // ES256 — the only alg the account contract verifies
              { type: "public-key", alg: -257 },
            ],
            authenticatorSelection: {
              residentKey: "required",
              requireResidentKey: true,
              userVerification: "required", // load-bearing: hmac-secret/PRF keys on UV
            },
            attestation: "none",
            extensions: {
              prf: { eval: { first: request.prfFirstSalt as BufferSource } },
            } as AuthenticationExtensionsClientInputs,
          },
        }),
      this.timing,
    )) as PublicKeyCredential | null
    if (!credential) throw new Error("Passkey creation returned no credential")

    const response = credential.response as AuthenticatorAttestationResponse
    if (response.getPublicKeyAlgorithm() !== -7) {
      throw new Error(
        "Passkey was created with a non-ES256 key; the account contract requires P-256",
      )
    }
    const spki = response.getPublicKey()
    if (!spki) throw new Error("Authenticator returned no public key")

    const extensions = credential.getClientExtensionResults() as { prf?: { results?: unknown } }
    return {
      credentialId: credential.id,
      pubkey: spkiToRawP256(new Uint8Array(spki)),
      prfFirst: decodePrf(extensions.prf?.results),
      authenticatorAttachment:
        (credential.authenticatorAttachment as "platform" | "cross-platform" | null) ?? undefined,
    }
  }

  async assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    const extensionInputs: Record<string, unknown> = {}
    if (request.prfFirstSalt) {
      extensionInputs.prf = { eval: { first: request.prfFirstSalt as BufferSource } }
    }
    const credential = (await withTabSlot(
      (signal) =>
        navigator.credentials.get({
          signal,
          publicKey: {
            rpId: request.rpId,
            challenge: request.challenge as BufferSource,
            userVerification: "required",
            allowCredentials: request.credentialIds?.map((id) => ({
              id: base64UrlToBytes(id) as BufferSource,
              type: "public-key" as const,
            })),
            extensions: Object.keys(extensionInputs).length
              ? (extensionInputs as AuthenticationExtensionsClientInputs)
              : undefined,
          },
        }),
      this.timing,
    )) as PublicKeyCredential | null
    if (!credential) throw new Error("Passkey assertion returned no credential")

    const response = credential.response as AuthenticatorAssertionResponse
    const extensions = credential.getClientExtensionResults() as {
      prf?: { results?: unknown }
    }
    return {
      credentialId: credential.id,
      prfFirst: decodePrf(extensions.prf?.results),
      signatureDer: new Uint8Array(response.signature),
      authenticatorData: new Uint8Array(response.authenticatorData),
      clientDataJSON: new Uint8Array(response.clientDataJSON),
    }
  }
}
