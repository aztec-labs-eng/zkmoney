/**
 * Dev-only `?virtualPasskey`: a passkey that lives in this page, for browsers that have none to
 * offer. The page's ceremonies send their WebAuthn calls here instead of to `navigator.credentials`;
 * each waits on `VirtualPasskeySheet`, which stands in for the browser's passkey sheet, and the
 * answer is the bytes a browser would return (`virtualAuthenticator.ts`). Usage: the README's
 * "Virtual passkey".
 */
import { APPLE_ICLOUD_AAGUID, GPM_AAGUID, Network, ZERO_AAGUID } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import {
  bytesToBase64Url,
  currentUserAgentInfoSync,
  isRpDomainSuffix,
  type PasskeyHint,
  type UserAgentInfo,
  type WebAuthnCredentials,
} from "@obsidion/passkey-web"
import { type DeviceStorageKey, deviceStorage } from "../storage/rollupStorage"
import {
  ES256,
  type VirtualCredential,
  assertionFor,
  attestationFor,
  bytesOf,
  newCredential,
  routesOf,
} from "./virtualAuthenticator"

const ON_KEY: DeviceStorageKey = "webwallet.virtualPasskey"
const PASSKEYS_KEY: DeviceStorageKey = "webwallet.virtualPasskey.credentials"

/** The provider a passkey made on this device reports. */
export type VirtualProvider = "gpm" | "icloud" | "unnamed"

const PROVIDER_AAGUID: Record<VirtualProvider, string> = {
  gpm: GPM_AAGUID,
  icloud: APPLE_ICLOUD_AAGUID,
  unnamed: ZERO_AAGUID,
}

/** Where this browser keeps its own passkeys: iCloud names none on iOS, Chrome's is Google's. */
function homeProvider(ua: UserAgentInfo): VirtualProvider {
  if (ua.osFamily === "ios") return "unnamed"
  return ua.osFamily === "macos" && ua.browserFamily !== "chrome" ? "icloud" : "gpm"
}

/** One passkey a sign-in may pick, and the routes it can answer over. */
export type VirtualPasskeyChoice = {
  credentialId: string
  userName: string
  routes: readonly PasskeyHint[]
  /** Where the sheet opens: the request's first hint it can take, else where it was made. */
  route: PasskeyHint
}

/** The request the sheet shows. `id` tells one request from the next. */
export type VirtualPasskeyPrompt =
  | {
      id: number
      kind: "create"
      rpId: string
      userName: string
      routes: readonly PasskeyHint[]
      route: PasskeyHint
      /** The provider a passkey saved on this device names. */
      provider: VirtualProvider
    }
  | { id: number; kind: "get"; rpId: string; choices: readonly VirtualPasskeyChoice[] }

/** Continue on the sheet: the route that answers, the passkey picked, the provider it names. */
export type VirtualPasskeyAnswer = {
  route: PasskeyHint
  credentialId?: string
  provider?: VirtualProvider
}

export interface VirtualPasskey {
  /** Where the page's passkey ceremonies send their WebAuthn calls. */
  credentials: WebAuthnCredentials
  /** What it answers for `PublicKeyCredential.getClientCapabilities()`. */
  capabilities(): Promise<Record<string, boolean>>
  /** The request waiting on the sheet; undefined while none is. */
  prompt: ReadonlyStore<VirtualPasskeyPrompt | undefined>
  approve(answer: VirtualPasskeyAnswer): void
  /** Closes the sheet: the request fails as a dismissed browser sheet's does. */
  cancel(): void
}

/** WebAuthn's recommended default for a request that names no timeout and requires verification. */
const DEFAULT_TIMEOUT_MS = 300_000

/** Chrome's words for a sheet the user closed or let time out. */
const notAllowed = () =>
  new DOMException(
    "The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.",
    "NotAllowedError",
  )

const notSupported = () =>
  new DOMException("The virtual passkey answers public-key requests only.", "NotSupportedError")

/** Chromium's refusal of a second request while the tab's first is out. */
const alreadyPending = () => new DOMException("A request is already pending.", "NotAllowedError")

const foreignRp = () =>
  new DOMException(
    "The relying party ID is not a registrable domain suffix of, nor equal to the current domain.",
    "SecurityError",
  )

/** What an allowed credential's transports let the browser offer. `ble` is Chrome's phone route. */
const TRANSPORT_ROUTE: Record<string, PasskeyHint> = {
  "internal": "client-device",
  "hybrid": "hybrid",
  "ble": "hybrid",
  "usb": "security-key",
  "nfc": "security-key",
  "smart-card": "security-key",
}

function creationRoutes(attachment: AuthenticatorAttachment | undefined): readonly PasskeyHint[] {
  if (attachment === "platform") return ["client-device"]
  if (attachment === "cross-platform") return ["hybrid", "security-key"]
  return ["client-device", "hybrid", "security-key"]
}

/** A credential's routes, narrowed to those its request's transports name when any of them do. */
function reachable(
  credential: VirtualCredential,
  transports: readonly string[] | undefined,
): readonly PasskeyHint[] {
  const routes = routesOf(credential)
  const named = routes.filter((route) => transports?.some((t) => TRANSPORT_ROUTE[t] === route))
  return named.length ? named : routes
}

/** WebAuthn Level 3 `hints`, which the DOM lib does not declare yet. */
function hintsOf(options: object): readonly string[] {
  const { hints } = options as { hints?: unknown }
  return Array.isArray(hints) ? hints : []
}

/** The request's first hint among `routes`, else `fallback` when offered, else the first route. */
function preferred(
  routes: readonly PasskeyHint[],
  hints: readonly string[],
  fallback: PasskeyHint,
): PasskeyHint {
  const hinted = hints.find((hint) => routes.some((route) => route === hint)) as
    | PasskeyHint
    | undefined
  return hinted ?? (routes.includes(fallback) ? fallback : routes[0]!)
}

/**
 * The page's virtual passkey when this browser asked for one. Mainnet refuses it before the switch
 * is kept: a key in `localStorage` must never hold funds.
 */
export function openVirtualPasskey(
  network: Network,
  { search, origin }: Pick<Location, "search" | "origin"> = window.location,
): VirtualPasskey | undefined {
  const param = new URLSearchParams(search).get("virtualPasskey")
  if (param === "off") deviceStorage.removeItem(ON_KEY)
  if (param === "off" || (param === null && deviceStorage.getItem(ON_KEY) !== "on")) {
    return undefined
  }
  if (network === Network.MAINNET) {
    throw new WalletError(
      "config.invalid",
      "?virtualPasskey keeps the passkey's key in localStorage — not valid on mainnet. Open ?virtualPasskey=off.",
    )
  }
  deviceStorage.setItem(ON_KEY, "on")
  return createVirtualPasskey(origin)
}

function createVirtualPasskey(origin: string): VirtualPasskey {
  const prompt = memoryStore<VirtualPasskeyPrompt | undefined>(undefined)
  let shown = 0
  let pending:
    | { answer: (answer: VirtualPasskeyAnswer) => void; refuse: (error: unknown) => void }
    | undefined

  const held = (): VirtualCredential[] =>
    JSON.parse(deviceStorage.getItem(PASSKEYS_KEY) ?? "[]") as VirtualCredential[]
  const save = (credential: VirtualCredential) =>
    deviceStorage.setItem(PASSKEYS_KEY, JSON.stringify([...held(), credential]))
  const { hostname } = new URL(origin)
  const rpIdOf = (rpId: string | undefined) => {
    const id = rpId ?? hostname
    if (!isRpDomainSuffix(hostname, id)) throw foreignRp()
    return id
  }

  /** Shows the sheet until it answers, the request's signal ends it, or its timeout runs out. */
  function ask(
    request: (id: number) => VirtualPasskeyPrompt,
    { signal, timeout }: { signal?: AbortSignal | null; timeout?: number },
  ): Promise<VirtualPasskeyAnswer> {
    if (pending) return Promise.reject(alreadyPending())
    if (signal?.aborted) return Promise.reject(signal.reason)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => pending?.refuse(notAllowed()), timeout ?? DEFAULT_TIMEOUT_MS)
      const end = () => {
        pending = undefined
        clearTimeout(timer)
        signal?.removeEventListener("abort", aborted)
        prompt.set(undefined)
      }
      const aborted = () => {
        end()
        reject(signal!.reason)
      }
      signal?.addEventListener("abort", aborted, { once: true })
      pending = {
        answer: (answer) => {
          end()
          resolve(answer)
        },
        refuse: (error) => {
          end()
          reject(error)
        },
      }
      prompt.set(request(++shown))
    })
  }

  return {
    prompt: prompt.readonly,
    approve: (answer) => pending?.answer(answer),
    cancel: () => pending?.refuse(notAllowed()),
    capabilities: async () => ({
      "hybridTransport": true,
      "passkeyPlatformAuthenticator": true,
      "userVerifyingPlatformAuthenticator": true,
      "extension:prf": true,
    }),
    credentials: {
      async create(options) {
        const publicKey = options?.publicKey
        if (!publicKey?.pubKeyCredParams.some((param) => param.alg === ES256)) throw notSupported()
        const rpId = rpIdOf(publicKey.rp.id)
        const routes = creationRoutes(publicKey.authenticatorSelection?.authenticatorAttachment)
        const answer = await ask(
          (id) => ({
            id,
            kind: "create",
            rpId,
            userName: publicKey.user.name,
            routes,
            route: preferred(routes, hintsOf(publicKey), routes[0]!),
            provider: homeProvider(currentUserAgentInfoSync()),
          }),
          { signal: options?.signal, timeout: publicKey.timeout },
        )
        const credential = newCredential(publicKey, rpId, answer.route)
        const provider = answer.route === "client-device" ? answer.provider : undefined
        save(credential)
        const aaguid = PROVIDER_AAGUID[provider ?? "unnamed"]
        return (await attestationFor(
          credential,
          publicKey,
          origin,
          aaguid,
        )) as unknown as Credential
      },
      async get(options) {
        const publicKey = options?.publicKey
        if (!publicKey) throw notSupported()
        const rpId = rpIdOf(publicKey.rpId)
        const allowed = publicKey.allowCredentials?.map((c) => ({
          ...c,
          id: bytesToBase64Url(bytesOf(c.id)),
        }))
        const candidates = held()
          .filter(
            (c) => c.rpId === rpId && (!allowed?.length || allowed.some((a) => a.id === c.id)),
          )
          .reverse()
        const choices = candidates.map((c) => {
          const routes = reachable(c, allowed?.find((a) => a.id === c.id)?.transports)
          return {
            credentialId: c.id,
            userName: c.userName,
            routes,
            route: preferred(routes, hintsOf(publicKey), c.route),
          }
        })
        const answer = await ask((id) => ({ id, kind: "get", rpId, choices }), {
          signal: options?.signal,
          timeout: publicKey.timeout,
        })
        const credential = candidates.find((c) => c.id === answer.credentialId)
        if (!credential) throw notAllowed()
        const assertion = await assertionFor(credential, publicKey, answer.route, origin)
        return assertion as unknown as Credential
      },
    },
  }
}
