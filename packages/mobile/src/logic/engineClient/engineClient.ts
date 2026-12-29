import type {
  BackupPasskeyMethod,
  BackupPlace,
  BridgedStores,
  CreatingMethod,
  EngineAccount,
  EngineActivity,
  EngineChats,
  EngineContacts,
  EngineFailure,
  EngineInvest,
  EngineMethod,
  EngineNotifications,
  EngineReply,
  EngineRequests,
  EngineSavings,
  EngineState,
  LoginMethod,
  PageStoreName,
  PhoneKeyMethod,
  ProtocolVersion,
  SignedMethod,
  SignedParams,
  StoreName,
  StoreValues,
} from "@obsidion/mobile-engine/protocol"
import { followPayment, type EnginePayment } from "../payment/payment.ts"
import { createReports, type Reports } from "../report/report.ts"

/** The bridge protocol this app speaks: a page that posts another can't serve it. */
export const PROTOCOL: ProtocolVersion = 60

/** The account as the screens read it: the page's, with the Stores the client follows for it. */
export interface WalletAccount extends EngineAccount {
  /** Absent until the page lists it. */
  activity?: EngineActivity
  /** Absent until the page lists it. */
  contacts?: EngineContacts
  /** Absent until the page lists it. */
  chats?: EngineChats
  /** The bell. Absent until the page lists it. */
  notifications?: EngineNotifications
  /** What Savings holds and earns. Absent until the page reads it. */
  savings?: EngineSavings
  /** The investing assets, such as ETH, and what the account holds of each. Absent until read. */
  invest?: EngineInvest
}

/** The page's state, as the screens read it. */
export type WalletState = Omit<EngineState, "account"> & { account?: WalletAccount }

/** The Stores the client folds into the account. */
const FOLDED: readonly StoreName[] = [
  "activity",
  "contacts",
  "chats",
  "notifications",
  "savings",
  "invest",
]

/** The page's own Stores, which it serves with no account signed in (`PageStoreName`). */
const PAGE_STORES: readonly string[] = [
  "linkClaim",
  "linkRequest",
] satisfies readonly PageStoreName[]

/**
 * A passkey of a remembered account, by its id (base64url). `backup` for one the web wallet added,
 * not the passkey the account signed up with. `manager` names the passkey manager it is saved in,
 * such as 1Password, and `securityKey` marks one made on a security key, where the page knew them.
 */
export interface RememberedPasskey {
  credentialId: string
  backup?: true
  manager?: string
  securityKey?: true
}

/**
 * An account the phone remembers, by its @tag and the id (base64url) of the passkey that last
 * logged in to it. The native module puts the account each sign-in or sign-up opens first, and a
 * sign-out keeps it, so a launch can offer the accounts before any passkey. `registering` from a
 * sign-up until the app tells the module its @tag registered: until then only this phone's data
 * opens it.
 */
export interface RememberedAccount {
  tag: string
  credentialId: string
  registering?: true
  /**
   * Every passkey of the account the page named at a log-in. Absent until one names them, as for
   * an account remembered by an earlier build, and for a new account, whose one passkey is
   * `credentialId`'s.
   */
  passkeys?: readonly RememberedPasskey[]
}

/** How the phone checks its owner: Face ID or Touch ID on iOS, `biometrics` on Android. */
export interface UnlockMethod {
  kind: "faceID" | "touchID" | "biometrics"
  /** One is set up, and the app may use it. */
  ready: boolean
}

/** Why the account the phone kept didn't open, when the check ended before the page had its key. */
export type KeptMiss = "none" | "cancelled" | "fallback" | "invalidated"

/** What the client needs of the native module, so a test can stand in for it. */
export interface EngineNative {
  start(): Promise<string | null>
  request(method: string, params: string): Promise<string>
  requestSigned(method: string, params: string): Promise<string>
  requestCreating(method: string, params: string): Promise<string>
  requestPhoneKey(method: string, params: string): Promise<string>
  phoneKeyAvailable(): boolean
  requestBackupPasskey(method: string, params: string): Promise<string>
  backupPasskeyPlaces(): BackupPlace[]
  passkeyDomain(): string | null
  rememberedAccounts(): string
  forgetRememberedAccount(credentialId: string): void
  securityKeyPasskeys(): readonly string[]
  rememberRegistered(tag: string): void
  signInWithPasskey(credentialId: string | null): Promise<string | null>
  phoneKeySignIns(): Promise<string>
  signInWithPhoneKey(credentialId: string): Promise<string | null>
  keepsAccount(): boolean
  unlockMethod(): UnlockMethod | null
  openKeptAccount(): Promise<{ outcome: "opened"; reply: string } | { outcome: KeptMiss }>
  addListener(
    event: "onState",
    listener: (event: { state: string | null }) => void,
  ): { remove(): void }
  addListener(event: "onStores", listener: (event: { values: string }) => void): { remove(): void }
}

/**
 * One of the page's Stores, as front-core's `ReadonlyStore`, for `useSyncExternalStore`. Undefined
 * until the page posts its first value, and while no account is signed in.
 */
export interface EngineStore<T> {
  get(): T | undefined
  subscribe(listener: () => void): () => void
}

/** The wallet page, as the app's screens read it. */
export interface EngineClient {
  /**
   * For `useSyncExternalStore`: the same object until the page posts a new state. Undefined until
   * the page posts one, and again when iOS ends its process.
   */
  getState(): WalletState | undefined
  /** Hears each new state, and each change of the account the phone remembers. */
  subscribe(listener: () => void): () => void
  /**
   * For `useSyncExternalStore`: the accounts the phone remembers, the last used first, read at once
   * from the first frame. The same array until it changes, which a sign-in, a sign-up,
   * `forgetRemembered` and `rememberRegistered` do.
   */
  getRemembered(): readonly RememberedAccount[]
  /**
   * Forgets the account whose last used passkey is `credentialId`. An account signed in stays
   * signed in.
   */
  forgetRemembered(credentialId: string): void
  /** The passkeys the phone has seen on a security key, by id. Read at once. */
  securityKeyPasskeys(): readonly string[]
  /** The account `tag` has registered its @tag, so the way in lists it with the others. */
  rememberRegistered(tag: string): void
  /**
   * Starts the page once; a later call gets the first's promise, unless that start failed, when it
   * asks the native module again. Rejects when the app cannot host the page, such as a build
   * without it.
   */
  start(): Promise<void>
  /** Never rejects: a failure is a reply. */
  request<M extends EngineMethod>(
    method: M,
    params: EngineRequests[M]["params"],
  ): Promise<EngineReply<M>>
  /**
   * A payment, made from the tap that confirms it: the page may ask the passkey for one
   * signature. Never rejects.
   */
  requestSigned<M extends SignedMethod>(method: M, params: SignedParams<M>): Promise<EngineReply<M>>
  /**
   * A sign-up, made from the tap that confirms it: the page may have iOS create one passkey, which
   * signs from then on. Never rejects.
   */
  requestCreating<M extends CreatingMethod>(
    method: M,
    params: EngineRequests[M]["params"],
  ): Promise<EngineReply<M>>
  /**
   * A second key's choice, made from the tap that confirms it: the page may have the phone make one
   * phone key. Never rejects.
   */
  requestPhoneKey<M extends PhoneKeyMethod>(
    method: M,
    params: EngineRequests[M]["params"],
  ): Promise<EngineReply<M>>
  /** Whether this phone can make a phone key now: Face ID or a fingerprint is set up for the app. */
  phoneKeyAvailable(): boolean
  /**
   * A backup passkey's choice, made from the tap that confirms it: the page may have the phone
   * create one passkey where the person picked, while the sign-up passkey stays the one that
   * signs. Never rejects.
   */
  requestBackupPasskey<M extends BackupPasskeyMethod>(
    method: M,
    params: EngineRequests[M]["params"],
  ): Promise<EngineReply<M>>
  /** Where this phone can create a backup passkey now: on a security key, or in a password manager. */
  backupPasskeyPlaces(): BackupPlace[]
  /** The bundled page's passkey domain. */
  passkeyDomain: string | undefined
  /**
   * Asks the phone for a passkey and signs in the account it opens: with `credentialId`, the
   * remembered account's passkey alone, else any passkey of the domain, another device's included.
   * It may be asked while the page boots: it starts the page, and the passkey's answer waits for
   * the page and its wallet. Never rejects. Undefined when the user dismissed the passkey sheet.
   */
  signInWithPasskey(credentialId?: string): Promise<EngineReply<"signIn"> | undefined>
  /**
   * The remembered accounts whose phone key can log in now, by their passkey's id: the phone holds
   * a ready key in the slot it remembered with the account. Asked of the phone each time, with no
   * prompt. None in a build without the multi-passkey flow, and none when the phone can't say.
   */
  phoneKeySignIns(): Promise<readonly string[]>
  /**
   * Asks Face ID or a fingerprint for the phone key of the remembered account whose passkey is
   * `credentialId`, and signs in the account it opens, which then signs with that passkey. The
   * key's secret goes from the phone to the page, never through here. Never rejects: a page's
   * refusal comes back as `phoneKey.refused`. Undefined when the person closed the check.
   */
  signInWithPhoneKey(credentialId: string): Promise<EngineReply<"phoneKeySignIn"> | undefined>
  /**
   * Whether the phone keeps an account that opens with Face ID or a fingerprint. Asked of the phone
   * each time: a sign-in, a sign-out, Settings and iOS or Android itself change it.
   */
  keepsAccount(): boolean
  /** How the phone checks its owner, asked each time: the person may set one up while away. */
  unlockMethod(): UnlockMethod | undefined
  /**
   * Asks for Face ID or a fingerprint and opens the account the phone kept, without its passkey.
   * It starts the page, and the kept key goes from the phone to the page, never through here.
   * Never rejects: a failure is a reply.
   */
  openKeptAccount(): Promise<
    { outcome: "opened"; reply: EngineReply<"reopen"> } | { outcome: KeptMiss }
  >
  /**
   * The signed-in account's Store named `name`, or the page's own, which needs no account. The page
   * sends its value while something subscribes, and the same object comes back for the same name.
   */
  store<S extends StoreName>(name: S): EngineStore<BridgedStores[S]>
  /** The payment the account runs, or ran last, from `paymentRun` and `operations`. */
  payment: EngineStore<EnginePayment>
  /** The failures the person reported with `sendReport`, each once. */
  reports: Reports
  /** The demo's sample wallet, served from memory in place of the wallet page. */
  demo?: true
}

/** The native module's codes for a sign-in that failed, as the client words them. */
const SIGN_IN_FAILURES: Record<string, string> = {
  // Android had no passkey of the domain to offer. iOS offers another device's, so it never says.
  WalletEngineNoPasskey: "passkey.none",
  // The phone has no screen lock, so no passkey sheet came up. The page fails a sign-up the same way.
  WalletEngineNoScreenLock: "passkey.noScreenLock",
  // The passkey answered, and the page did not load in time to take the answer.
  WalletEnginePageNotLoaded: "wallet.notReady",
  // iOS has not verified the passkey domain for the app, so no passkey sheet came up.
  WalletEnginePasskeyUnverified: "passkey.unverified",
}

/** The native module's codes for a phone key's log-in that failed, as the client words them. */
const PHONE_KEY_FAILURES: Record<string, string> = {
  // The phone's faces or fingerprints changed since the key was made, so it opens nothing.
  WalletEnginePhoneKeyInvalidated: "phoneKey.invalidated",
  // The slot the phone remembered with the account holds no key.
  WalletEnginePhoneKeyMissing: "phoneKey.missing",
  // Face ID or the fingerprint check can't approve the key now, as in a lockout.
  WalletEnginePhoneKeyCheck: "phoneKey.unavailable",
  // The page took the key, and the phone ended it or a new page replaced it before it replied.
  WalletEnginePageLost: "wallet.lost",
}

/** The page's refusals of a phone key's log-in: the account doesn't open with that key. */
const PHONE_KEY_REFUSALS: ReadonlySet<string> = new Set([
  "account.unlockFailed",
  "identity.unverified",
  "passkey.ambiguous",
  "passkey.noWallet",
])

/** A phone key's log-in as the app words it: a refusal is the phone key's, not a passkey's. */
function phoneKeyReply(reply: EngineReply<"phoneKeySignIn">): EngineReply<"phoneKeySignIn"> {
  if (reply.ok || reply.failure.unreachable || !PHONE_KEY_REFUSALS.has(reply.failure.code))
    return reply
  const { detail, report } = reply.failure
  const failure = { code: "phoneKey.refused", ...(detail && { detail }), ...(report && { report }) }
  return { ok: false, failure }
}

/**
 * A request's failure, by the native module's name for its error. A page that has not started or
 * loaded could not take the request: the wallet is still starting. One that took it and went away
 * may still run it. Every other error is the app's own, and keeps a code of its own.
 */
const REQUEST_FAILURES: Record<string, string> = {
  WalletEngineNotStarted: "wallet.notReady",
  WalletEnginePageNotLoaded: "wallet.notReady",
  WalletEnginePageLost: "wallet.lost",
  // iOS refused a sign-up's passkey before any sheet came up.
  WalletEnginePasskeyUnverified: "passkey.unverified",
  WalletEngineRefused: "native.refused",
  WalletEngineReply: "native.reply",
  WalletEnginePasskeyAnswer: "native.passkeyAnswer",
  WalletEnginePasskeyUnavailable: "native.passkeyUnavailable",
  WalletEngineNoWindow: "native.noWindow",
  WalletEnginePageMissing: "native.pageMissing",
}

/**
 * The native module's name for an error: Android's errors carry it as their code, and iOS's carry
 * the code expo-modules derives from it, such as `ERR_WALLET_ENGINE_NO_WINDOW`.
 */
export function nativeName(e: unknown): string {
  const code = String((e as { code?: unknown } | null)?.code)
  const [, words] = /^ERR_WALLET_ENGINE_([A-Z_]+)$/.exec(code) ?? []
  if (!words) return code
  return `WalletEngine${words
    .split("_")
    .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
    .join("")}`
}

/** The passkeys in a remembered account's `passkeys`, without anything that is not one. */
function passkeysFrom(listed: unknown): RememberedPasskey[] {
  if (!Array.isArray(listed)) return []
  return listed.flatMap((item: unknown) => {
    const { credentialId, backup, manager, securityKey } = (item ??
      {}) as Partial<RememberedPasskey>
    if (typeof credentialId !== "string" || !credentialId) return []
    return [
      {
        credentialId,
        ...(backup === true && { backup }),
        ...(typeof manager === "string" && manager && { manager }),
        ...(securityKey === true && { securityKey }),
      },
    ]
  })
}

/** The items of the native module's JSON array, or none when it is not one. */
function arrayFrom(json: string): readonly unknown[] {
  let items: unknown
  try {
    items = JSON.parse(json)
  } catch {
    return []
  }
  return Array.isArray(items) ? items : []
}

/** The passkey ids in the native module's JSON, without anything that is not one. */
const credentialIdsFrom = (json: string): readonly string[] =>
  arrayFrom(json).filter((item): item is string => typeof item === "string" && item.length > 0)

/** The remembered accounts in the native module's JSON, without anything that is not one. */
function rememberedFrom(json: string): readonly RememberedAccount[] {
  return arrayFrom(json).flatMap((item: unknown) => {
    const { tag, credentialId, registering, passkeys } = (item ?? {}) as Partial<RememberedAccount>
    if (typeof tag !== "string" || !tag || typeof credentialId !== "string" || !credentialId)
      return []
    const listed = passkeysFrom(passkeys)
    return [
      {
        tag,
        credentialId,
        ...(registering === true && { registering }),
        ...(listed.length > 0 && { passkeys: listed }),
      },
    ]
  })
}

/** front-core writes a bigint as `{ "$bigint": "<decimal>" }`, so its exact value crosses. */
const revive = (_key: string, value: unknown) =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as { $bigint?: unknown }).$bigint === "string"
    ? BigInt((value as { $bigint: string }).$bigint)
    : value

/** The requests of the multi-passkey flow, which a build without it never sends. */
const MULTI_PASSKEY: ReadonlySet<EngineMethod> = new Set<EngineMethod>([
  "signUpAction",
  "accountProtection",
  "keyAdd",
  "keyAddCreate",
  "keyAddSign",
  "phoneKeySignIn",
])

/**
 * `multiPasskey`: the build shows the multi-passkey flow, as `app.config.ts` sets it for its
 * variant. Without it the client sends none of the flow's requests, and the phone can make neither
 * a phone key nor a backup passkey.
 */
export function createEngineClient(
  native: EngineNative,
  { multiPasskey = false }: { multiPasskey?: boolean } = {},
): EngineClient {
  let state: EngineState | undefined
  /** `state` with the account's Stores. Undefined while stale. */
  let view: WalletState | undefined
  let stale = true
  let remembered = rememberedFrom(native.rememberedAccounts())
  let started: Promise<void> | undefined
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) listener()
  }
  type Held = { name: string; value: unknown; listeners: Set<() => void> }
  /** Each Store something subscribes to, by name, which is also its subscription's id. */
  const stores = new Map<string, Held>()
  const handles = new Map<string, EngineStore<unknown>>()
  /**
   * Gives each Store its next value, then tells their listeners, so a listener that reads several
   * Stores never sees half of a batch.
   */
  const settle = (held: Held[], next: (name: string) => unknown) => {
    for (const h of held) h.value = next(h.name)
    for (const h of held) for (const listener of h.listeners) listener()
  }
  /** Stores whose last subscribe failed, which the next state asks for again. */
  const failed = new Set<string>()
  const subscribeStore = async (name: string) => {
    failed.delete(name)
    const reply = await ask("request", "storeSubscribe", { id: name, store: name })
    if (!reply.ok && stores.has(name)) failed.add(name)
  }
  /**
   * The sign-ins whose passkey iOS refused, as it has not verified the passkey domain for the app,
   * which the page counts once it has posted a state: a sign-in may come before the page loads. One
   * the page could not take, as it had not loaded, waits for its next state.
   */
  const unverifiedSignIns: LoginMethod[] = []
  const countUnverified = () => {
    if (!state) return
    for (const method of unverifiedSignIns.splice(0))
      void ask("request", "reportPasskeyUnverified", { method }).then((reply) => {
        if (!reply.ok && reply.failure.code === "wallet.notReady") unverifiedSignIns.push(method)
      })
  }
  /** The page serves the Store `name` now: its own with any page, an account's once one opens. */
  const serves = (name: string) => (PAGE_STORES.includes(name) ? !!state : !!state?.account)
  const take = (json: string | null) => {
    const before = state
    state = json === null ? undefined : (JSON.parse(json) as EngineState)
    stale = true
    // The values were the last page's, or the last account's. A new page, or a new account, holds
    // no subscriptions: each of those Stores subscribes again.
    const gone = [...stores.values()].filter((held) =>
      PAGE_STORES.includes(held.name)
        ? !before || !state
        : before?.account?.address !== state?.account?.address,
    )
    settle(
      gone.filter((held) => held.value !== undefined),
      () => undefined,
    )
    for (const held of gone) failed.add(held.name)
    for (const name of [...failed]) {
      if (!stores.has(name)) failed.delete(name)
      else if (serves(name)) void subscribeStore(name)
    }
    countUnverified()
    notify()
  }
  /** After a sign-in or a sign-up, which may have changed the accounts the phone remembers. */
  const reread = () => {
    const next = rememberedFrom(native.rememberedAccounts())
    if (JSON.stringify(next) === JSON.stringify(remembered)) return
    remembered = next
    notify()
  }
  const start = () =>
    (started ??= native.start().then(
      (last) => {
        // Reloading the app's JavaScript leaves the page running, so its last state arrives here.
        if (last && !state) take(last)
      },
      (e: unknown) => {
        started = undefined
        throw e
      },
    ))
  native.addListener("onState", (event) => take(event.state))
  native.addListener("onStores", (event) => {
    const values = JSON.parse(event.values, revive) as StoreValues
    const changed = Object.keys(values).flatMap((name) => stores.get(name) ?? [])
    // One view for the whole batch.
    if (changed.some((held) => FOLDED.includes(held.name as StoreName))) stale = true
    // The page posts a Store that empties as null.
    settle(changed, (name) => values[name] ?? undefined)
  })
  const ask = async (
    via:
      | "request"
      | "requestSigned"
      | "requestCreating"
      | "requestPhoneKey"
      | "requestBackupPasskey",
    method: string,
    params: unknown,
  ) => {
    if (!multiPasskey && MULTI_PASSKEY.has(method as EngineMethod))
      return { ok: false, failure: { code: "invariant", detail: `this build has no ${method}` } }
    try {
      const reply = JSON.parse(await native[via](method, JSON.stringify(params)))
      traceInDev(method, reply)
      return reply
    } catch (e) {
      const code = REQUEST_FAILURES[nativeName(e)] ?? "native.failed"
      return { ok: false, failure: { code, detail: String(e) } }
    } finally {
      // A development build's recorded sign-in goes this way, and a sign-up remembers its account.
      if (method === "signIn" || method === "signUp") reread()
    }
  }
  /**
   * A development build logs each failed reply's trace from the page, which Metro's terminal and
   * the phone's log box show, so a failure can be copied whatever screen shows it.
   */
  const traceInDev = (method: string, reply: { ok: boolean; failure?: EngineFailure }) => {
    if (reply.ok || !reply.failure || reply.failure.code === "aborted") return
    const { failure } = reply
    const id = failure.report
    const head = `[engine] ${method} failed: ${failure.code}${
      failure.detail ? `: ${failure.detail}` : ""
    }`
    if (!id || method === "failureTrace") return console.warn(head)
    void native
      .request("failureTrace", JSON.stringify({ failure: id }))
      .then((json) => {
        const trace = JSON.parse(json) as { ok: boolean; value?: string }
        console.warn(trace.ok ? `${head}\n${trace.value}` : head)
      })
      .catch(() => console.warn(head))
  }
  const store = <S extends StoreName>(name: S): EngineStore<BridgedStores[S]> => {
    let handle = handles.get(name)
    if (!handle) {
      handle = {
        get: () => stores.get(name)?.value,
        subscribe(listener) {
          let held = stores.get(name)
          if (!held) stores.set(name, (held = { name, value: undefined, listeners: new Set() }))
          held.listeners.add(listener)
          // A new account subscribes each Store again (`take`).
          if (held.listeners.size === 1 && serves(name)) void subscribeStore(name)
          return () => {
            held.listeners.delete(listener)
            if (held.listeners.size > 0) return
            stores.delete(name)
            void ask("request", "storeUnsubscribe", { id: name })
          }
        },
      }
      handles.set(name, handle)
    }
    return handle as EngineStore<BridgedStores[S]>
  }
  const value = <S extends StoreName>(name: S) =>
    stores.get(name)?.value as BridgedStores[S] | undefined
  const compose = (): WalletState | undefined => {
    if (!state?.account) return state
    const activity = value("activity")
    const contacts = value("contacts")
    const chats = value("chats")
    const notifications = value("notifications")
    const savings = value("savings")
    const invest = value("invest")
    return {
      ...state,
      account: {
        ...state.account,
        ...(activity && { activity }),
        ...(contacts && { contacts }),
        ...(chats && { chats }),
        ...(notifications && { notifications }),
        ...(savings && { savings }),
        ...(invest && { invest }),
      },
    }
  }
  // The screens read these with the account, so the client follows them for as long as it lives.
  for (const name of FOLDED) store(name).subscribe(notify)
  return {
    getState() {
      if (stale) {
        view = compose()
        stale = false
      }
      return view
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    getRemembered: () => remembered,
    forgetRemembered(credentialId) {
      native.forgetRememberedAccount(credentialId)
      reread()
    },
    securityKeyPasskeys: () => native.securityKeyPasskeys(),
    rememberRegistered(tag) {
      native.rememberRegistered(tag)
      reread()
    },
    start,
    request: (method, params) => ask("request", method, params),
    requestSigned: (method, params) => ask("requestSigned", method, params),
    requestCreating: (method, params) => ask("requestCreating", method, params),
    requestPhoneKey: (method, params) => ask("requestPhoneKey", method, params),
    phoneKeyAvailable: () => multiPasskey && native.phoneKeyAvailable(),
    requestBackupPasskey: (method, params) => ask("requestBackupPasskey", method, params),
    backupPasskeyPlaces: () => (multiPasskey ? native.backupPasskeyPlaces() : []),
    passkeyDomain: native.passkeyDomain() ?? undefined,
    store,
    payment: followPayment(
      store("paymentRun"),
      store("operations"),
      Date.now,
      () => native.unlockMethod() ?? undefined,
    ),
    reports: createReports((params) => ask("request", "sendReport", params)),
    async signInWithPasskey(credentialId) {
      try {
        await start()
        const reply = await native.signInWithPasskey(credentialId ?? null)
        return reply === null ? undefined : JSON.parse(reply)
      } catch (e) {
        const thrown = nativeName(e)
        if (thrown === "WalletEnginePasskeyUnverified") {
          unverifiedSignIns.push(credentialId ? "pinned" : "chooser")
          countUnverified()
        }
        const named = SIGN_IN_FAILURES[thrown]
        // Otherwise, with no state the page is gone, and could not take the answer, or never
        // started. With one, iOS could not ask.
        const code = named ?? (state ? "account.unlockFailed" : "wallet.notReady")
        return { ok: false, failure: { code, detail: String(e) } }
      } finally {
        reread()
      }
    },
    async phoneKeySignIns() {
      if (!multiPasskey) return []
      try {
        return credentialIdsFrom(await native.phoneKeySignIns())
      } catch {
        // A phone that can't read its keys offers none.
        return []
      }
    },
    async signInWithPhoneKey(credentialId) {
      if (!multiPasskey)
        return { ok: false, failure: { code: "invariant", detail: "no phone key log-in here" } }
      try {
        await start()
        const reply = await native.signInWithPhoneKey(credentialId)
        return reply === null ? undefined : phoneKeyReply(JSON.parse(reply))
      } catch (e) {
        const thrown = nativeName(e)
        const named = PHONE_KEY_FAILURES[thrown] ?? SIGN_IN_FAILURES[thrown]
        // Otherwise, with no state the page is gone, and could not take the key, or never started.
        // With one, the phone failed to ask, which says nothing of the key, so it stays offered.
        const code = named ?? (state ? "phoneKey.unavailable" : "wallet.notReady")
        return { ok: false, failure: { code, detail: String(e) } }
      } finally {
        reread()
      }
    },
    keepsAccount: () => native.keepsAccount(),
    unlockMethod: () => native.unlockMethod() ?? undefined,
    async openKeptAccount() {
      try {
        await start()
        const opened = await native.openKeptAccount()
        if (opened.outcome !== "opened") return { outcome: opened.outcome }
        return { outcome: "opened", reply: JSON.parse(opened.reply) }
      } catch (e) {
        const code = SIGN_IN_FAILURES[nativeName(e)]
        const failure = { code: code ?? "wallet.notReady", detail: String(e) }
        return { outcome: "opened", reply: { ok: false, failure } }
      } finally {
        reread()
      }
    },
  }
}
