import { p256 } from "@noble/curves/p256"
import { hmac } from "@noble/hashes/hmac"
import { sha256 as nobleSha256 } from "@noble/hashes/sha256"
import type { IStorageAdapter } from "@obsidion/front-core"
import { MSK_PRF_SALT } from "@obsidion/sdk"
import {
  bytesToBase64Url,
  type PasskeyAssertRequest,
  type PasskeyAssertResult,
  type PasskeyAttachment,
  type PasskeyCeremony,
  type PasskeyCreateRequest,
  type PasskeyCreateResult,
} from "../../src/platform/auth/passkeyCeremony"

export class MemoryStorage implements IStorageAdapter {
  private map = new Map<string, string>()
  async getItem(key: string) {
    return this.map.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  async removeItem(key: string) {
    this.map.delete(key)
  }
  async clear() {
    this.map.clear()
  }
}

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))
}

/**
 * Which PRF a fake provider returns, by manager and by the route the request took. Mirrors the
 * measured table: the requesting browser applies K once; iCloud and GPM apply K again inside the
 * provider on the local route (GPM also over cross-device), 1Password never does. K is computed
 * here independently of the sdk's `contextualize` so a defect there cannot cancel out.
 */
export type FakeManager = "icloud" | "1password" | "gpm"
export type FakeRoute = "local" | "cross-device"

const K_PREFIX = new TextEncoder().encode("WebAuthn PRF")
export function contextualiseLocal(x: Uint8Array): Uint8Array {
  const buf = new Uint8Array(K_PREFIX.length + 1 + x.length)
  buf.set(K_PREFIX, 0)
  buf[K_PREFIX.length] = 0
  buf.set(x, K_PREFIX.length + 1)
  return nobleSha256(buf)
}

/** How many times K is applied to the salt the wallet sent before the provider's HMAC sees it. */
function hashesFor(manager: FakeManager, route: FakeRoute): number {
  if (manager === "1password") return route === "local" ? 0 : 1
  if (manager === "gpm") return route === "local" ? 1 : 2
  return 1
}

export function fakePrf(
  secret: Uint8Array,
  salt: Uint8Array,
  manager: FakeManager,
  route: FakeRoute,
): Uint8Array {
  let input = salt
  for (let i = 0; i < hashesFor(manager, route); i++) input = contextualiseLocal(input)
  return hmac(nobleSha256, secret, input)
}

export type FakeCeremonyOptions = {
  prfAtCreate?: boolean
  prfAtAssert?: boolean
  manager?: FakeManager
  route?: FakeRoute
  /** Overrides the attachment the route implies; `null` reports none. */
  attachment?: PasskeyAttachment | null
  /** Overrides the attachment reported on assertions only. */
  assertAttachment?: PasskeyAttachment | null
  /** `"unknown"` makes the flags unreadable on every response. */
  backupEligible?: boolean | "unknown"
  /** When false the provider returns only `first`, as a one-salt provider would. */
  secondSlot?: boolean
  /** When false the create response carries no readable authenticator data. */
  createAuthData?: boolean
  /** The provider id the create response reports; absent by default. */
  aaguid?: string
}

/** Deterministic authenticator: real P-256 signatures, PRF from a per-credential secret. */
export class FakePasskeyCeremony implements PasskeyCeremony {
  creds = new Map<string, { priv: Uint8Array; secret: Uint8Array }>()
  creates: PasskeyCreateRequest[] = []
  assertRequests: PasskeyAssertRequest[] = []
  /** Every assertion's `credentialIds`, in order: what the browser would show a picker for. */
  asserts: (string[] | undefined)[] = []

  constructor(public opts: FakeCeremonyOptions = {}) {}

  get manager(): FakeManager {
    return this.opts.manager ?? "icloud"
  }
  get route(): FakeRoute {
    return this.opts.route ?? "local"
  }

  private attachment(forAssert: boolean): PasskeyAttachment | undefined {
    const override =
      forAssert && this.opts.assertAttachment !== undefined
        ? this.opts.assertAttachment
        : this.opts.attachment
    if (override === null) return undefined
    if (override) return override
    return this.route === "local" ? "platform" : "cross-platform"
  }

  private backupEligible(): boolean | undefined {
    const be = this.opts.backupEligible ?? true
    return be === "unknown" ? undefined : be
  }

  /** The PRF this fake returns for `slot` on `route` (what the wallet's salt for that slot yields). */
  prfFor(
    credentialId: string,
    slot: "first" | "second",
    route: FakeRoute = this.route,
  ): Uint8Array {
    const cred = this.creds.get(credentialId)
    if (!cred) throw new Error(`unknown credential ${credentialId}`)
    const salt = slot === "first" ? MSK_PRF_SALT : contextualiseLocal(MSK_PRF_SALT)
    return fakePrf(cred.secret, salt, this.manager, route)
  }

  private prfOutputs(
    credentialId: string,
    request: { prfFirstSalt?: Uint8Array; prfSecondSalt?: Uint8Array },
  ) {
    const cred = this.creds.get(credentialId)!
    const out: { prfFirst?: Uint8Array; prfSecond?: Uint8Array } = {}
    if (request.prfFirstSalt) {
      out.prfFirst = fakePrf(cred.secret, request.prfFirstSalt, this.manager, this.route)
    }
    if (request.prfSecondSalt && (this.opts.secondSlot ?? true)) {
      out.prfSecond = fakePrf(cred.secret, request.prfSecondSalt, this.manager, this.route)
    }
    return out
  }

  private authData(): Uint8Array {
    const be = this.backupEligible()
    if (be === undefined) return new Uint8Array(20)
    const buf = crypto.getRandomValues(new Uint8Array(37))
    buf[32] = be ? 0x1d : 0x05
    return buf
  }

  async create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    this.creates.push(request)
    const priv = p256.utils.randomPrivateKey()
    const credentialId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))
    this.creds.set(credentialId, { priv, secret: crypto.getRandomValues(new Uint8Array(32)) })
    return {
      credentialId,
      pubkey: p256.getPublicKey(priv, false).slice(1),
      ...(this.opts.prfAtCreate ?? true ? this.prfOutputs(credentialId, request) : {}),
      authenticatorAttachment: this.attachment(false),
      backupEligible: this.opts.createAuthData ?? true ? this.backupEligible() : undefined,
      ...(this.opts.aaguid ? { aaguid: this.opts.aaguid } : {}),
    }
  }

  async assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    this.asserts.push(request.credentialIds)
    this.assertRequests.push(request)
    const credentialId = request.credentialIds?.[0] ?? [...this.creds.keys()][0]!
    const cred = this.creds.get(credentialId)
    if (!cred) throw new Error(`unknown credential ${credentialId}`)
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.get", challenge: bytesToBase64Url(request.challenge) }),
    )
    const authenticatorData = this.authData()
    const cdjHash = await sha256(clientDataJSON)
    const payload = new Uint8Array(authenticatorData.length + 32)
    payload.set(authenticatorData, 0)
    payload.set(cdjHash, authenticatorData.length)
    const signature = p256.sign(await sha256(payload), cred.priv)
    return {
      credentialId,
      ...(this.opts.prfAtAssert ?? true ? this.prfOutputs(credentialId, request) : {}),
      authenticatorAttachment: this.attachment(true),
      backupEligible: this.backupEligible(),
      signatureDer: signature.toDERRawBytes(),
      authenticatorData,
      clientDataJSON,
    }
  }
}
