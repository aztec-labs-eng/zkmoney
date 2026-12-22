import { p256 } from "@noble/curves/p256"
import { hmac } from "@noble/hashes/hmac"
import { encodeUserHandle } from "../../src/ceremony/userHandle.js"
import { sha256 as nobleSha256 } from "@noble/hashes/sha256"
import { MSK_PRF_SALT, ZERO_AAGUID } from "@obsidion/core/constants"
import { bestEffortSync } from "@obsidion/core/errors"
import { bytesToBase64Url } from "../../src/ceremony/bytes.js"
import type {
  PasskeyAssertRequest,
  PasskeyAssertResult,
  PasskeyAttachment,
  PasskeyCeremony,
  PasskeyCreateRequest,
  PasskeyCreateResult,
  PasskeyRequestHook,
  PasskeyRequestSignal,
} from "../../src/ceremony/passkeyCeremony.js"

export async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource))
}

export type FakeManager = "icloud" | "1password" | "gpm" | "security-key"
export type FakeRoute = "local" | "cross-device"

const K_PREFIX = new TextEncoder().encode("WebAuthn PRF")
export function contextualiseLocal(x: Uint8Array): Uint8Array {
  const buf = new Uint8Array(K_PREFIX.length + 1 + x.length)
  buf.set(K_PREFIX, 0)
  buf[K_PREFIX.length] = 0
  buf.set(x, K_PREFIX.length + 1)
  return nobleSha256(buf)
}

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
  discoverable?: boolean
  prfAtCreate?: boolean
  prfAtAssert?: boolean
  manager?: FakeManager
  route?: FakeRoute
  routeFromRequest?: boolean
  divergent?: boolean
  attachment?: PasskeyAttachment | null
  assertAttachment?: PasskeyAttachment | null
  assertHandle?: boolean
  backupEligible?: boolean | "unknown"
  userVerified?: boolean
  secondSlot?: boolean
  createAuthData?: boolean
  aaguid?: string
  transports?: readonly string[]
  extensionBytes?: number
  extensionsAlways?: boolean
  onRequest?: PasskeyRequestHook
  stableAuthenticator?: boolean
  assertOverride?: (request: PasskeyAssertRequest) => string
}

export class FakePasskeyCeremony implements PasskeyCeremony {
  creds = new Map<string, { priv: Uint8Array; secret: Uint8Array; handle: Uint8Array }>()
  creates: PasskeyCreateRequest[] = []
  assertRequests: PasskeyAssertRequest[] = []
  asserts: (string[] | undefined)[] = []

  constructor(public opts: FakeCeremonyOptions = {}) {}

  get manager(): FakeManager {
    return this.opts.manager ?? "icloud"
  }
  get route(): FakeRoute {
    return this.opts.route ?? "local"
  }

  private routeFor(request?: PasskeyAssertRequest): FakeRoute {
    if (!this.opts.routeFromRequest || !request) return this.route
    return request.hints?.includes("client-device") ? "local" : "cross-device"
  }

  private attachment(forAssert: boolean, route: FakeRoute): PasskeyAttachment | undefined {
    const override =
      forAssert && this.opts.assertAttachment !== undefined
        ? this.opts.assertAttachment
        : this.opts.attachment
    if (override === null) return undefined
    if (override) return override
    return route === "local" ? "platform" : "cross-platform"
  }

  private backupEligible(): boolean | undefined {
    const be = this.opts.backupEligible ?? true
    return be === "unknown" ? undefined : be
  }

  private userVerified(): boolean | undefined {
    return this.backupEligible() === undefined ? undefined : this.opts.userVerified ?? true
  }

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
    route: FakeRoute = this.route,
  ) {
    const cred = this.creds.get(credentialId)!
    const diverge = this.opts.divergent && route === "local"
    const prf = (salt: Uint8Array) => {
      const value = fakePrf(cred.secret, salt, this.manager, route)
      return diverge ? contextualiseLocal(value) : value
    }
    const out: { prfFirst?: Uint8Array; prfSecond?: Uint8Array } = {}
    if (request.prfFirstSalt) out.prfFirst = prf(request.prfFirstSalt)
    if (request.prfSecondSalt && (this.opts.secondSlot ?? true)) {
      out.prfSecond = prf(request.prfSecondSalt)
    }
    return out
  }

  private authData(prfRequested = true): Uint8Array {
    const be = this.backupEligible()
    if (be === undefined) return new Uint8Array(20)
    const extra = prfRequested || this.opts.extensionsAlways ? this.opts.extensionBytes ?? 0 : 0
    const buf = this.opts.stableAuthenticator
      ? new Uint8Array(37 + extra)
      : crypto.getRandomValues(new Uint8Array(37 + extra))
    const uv = this.userVerified() ? 0 : 0x04
    buf[32] = ((be ? 0x1d : 0x05) & ~uv) | (extra > 0 ? 0x80 : 0)
    return buf
  }

  private notify(signal: PasskeyRequestSignal): void {
    bestEffortSync("unknown", () => this.opts.onRequest?.(signal), undefined)
  }

  async create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult> {
    this.creates.push(request)
    this.notify({ phase: "issued", kind: "create", request })
    const priv = p256.utils.randomPrivateKey()
    const credentialId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)))
    const handle = encodeUserHandle(request.userName, request.provenance)
    this.creds.set(credentialId, {
      priv,
      secret: crypto.getRandomValues(new Uint8Array(32)),
      handle,
    })
    request.onWritten?.(credentialId)
    const authData = this.opts.createAuthData ?? true
    const result: PasskeyCreateResult = {
      credentialId,
      pubkey: p256.getPublicKey(priv, false).slice(1),
      ...(this.opts.prfAtCreate ?? true ? this.prfOutputs(credentialId, request, this.route) : {}),
      authenticatorAttachment: this.attachment(false, this.route),
      backupEligible: authData ? this.backupEligible() : undefined,
      userVerified: authData ? this.userVerified() : undefined,
      ...(this.opts.aaguid && this.opts.aaguid !== ZERO_AAGUID ? { aaguid: this.opts.aaguid } : {}),
      ...(authData && this.opts.aaguid ? { attestedAaguid: this.opts.aaguid } : {}),
      transports: this.opts.transports,
      ...(this.opts.discoverable === undefined ? {} : { discoverable: this.opts.discoverable }),
      userHandle: handle,
    }
    this.notify({
      phase: "answered",
      kind: "create",
      request,
      evidence: {
        authenticatorAttachment: result.authenticatorAttachment,
        backupEligible: result.backupEligible,
        aaguid: result.attestedAaguid ?? result.aaguid,
        transports: result.transports,
        ...(result.discoverable === undefined ? {} : { reportedRk: result.discoverable }),
      },
    })
    return result
  }

  async assert(request: PasskeyAssertRequest): Promise<PasskeyAssertResult> {
    request.signal?.throwIfAborted()
    this.asserts.push(request.credentialIds)
    this.assertRequests.push(request)
    this.notify({ phase: "issued", kind: "assert", request })
    const override = this.opts.assertOverride
    this.opts.assertOverride = undefined
    const credentialId = override
      ? override(request)
      : request.credentialIds?.[0] ?? [...this.creds.keys()][0]!
    const cred = this.creds.get(credentialId)
    if (!cred) throw new Error(`unknown credential ${credentialId}`)
    const route = this.routeFor(request)
    const clientDataJSON = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.get", challenge: bytesToBase64Url(request.challenge) }),
    )
    const authenticatorData = this.authData(
      request.prfFirstSalt !== undefined || request.prfSecondSalt !== undefined,
    )
    const cdjHash = await sha256(clientDataJSON)
    const payload = new Uint8Array(authenticatorData.length + 32)
    payload.set(authenticatorData, 0)
    payload.set(cdjHash, authenticatorData.length)
    const signature = p256.sign(await sha256(payload), cred.priv)
    const result: PasskeyAssertResult = {
      credentialId,
      ...(this.opts.prfAtAssert ?? true ? this.prfOutputs(credentialId, request, route) : {}),
      authenticatorAttachment: this.attachment(true, route),
      backupEligible: this.backupEligible(),
      userVerified: this.userVerified(),
      signatureDer: signature.toDERRawBytes(),
      authenticatorData,
      clientDataJSON,
      ...(this.opts.assertHandle ?? true ? { userHandle: cred.handle } : {}),
    }
    this.notify({
      phase: "answered",
      kind: "assert",
      request,
      evidence: {
        authenticatorAttachment: result.authenticatorAttachment,
        backupEligible: result.backupEligible,
      },
    })
    return result
  }
}
