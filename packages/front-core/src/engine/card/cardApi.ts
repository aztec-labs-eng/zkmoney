/**
 * The HTTP client of the Card API (interfaces.md 5). Each call but `health`, `salt` and `bind`
 * carries the card auth header. A tier 2 route answers 501, which the client turns into
 * `card.unavailable` with the API's code as detail. A refusal that carries a reason (409) becomes
 * `card.refused`. The client reads the wire shapes and gives typed values: it holds no state.
 */
import { hexToBytes } from "@noble/hashes/utils"
import { WalletError, bestEffort } from "../errors"
import { cardAuthHeader } from "./cardAuth"
import { hexToBigint } from "./record"
import type {
  AddCardCosign,
  ApplicationStatus,
  AuthSalt,
  CardApplication,
  CardConfig,
  CardNotice,
  CardRow,
  CardTransaction,
  PendingCaps,
  PendingDeposit,
  Shortfall,
  TxnStatus,
  VaultSummary,
  WithdrawBlock,
  WithdrawCosign,
} from "./cardTypes"

type Json = Record<string, unknown>

export interface CardApiDeps {
  baseUrl: string
  /** The account address, as the Card System knows it. */
  account(): string
  fetch: typeof fetch
  /** Milliseconds since the epoch. */
  now(): number
  /** The card auth key, or undefined while the wallet has none. */
  authKey(): Promise<Uint8Array | undefined>
}

export interface BindRequest {
  account: string
  authPubKey: string
  epoch: number
  /** Hex of the nonce in the bind digest. */
  nonce: string
  passkey: {
    publicKeyX: string
    publicKeyY: string
    authenticatorData: string
    clientDataJSON: string
    signature: string
  }
  accountInstance: unknown
}

export interface ApplicationRequest {
  kycToken: string
  phone: string
  email: string
  signedAt: number
}

const unhex = (s: string): Uint8Array => hexToBytes(s.replace(/^0x/, ""))

const obj = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback)
const num = (v: unknown, fallback = 0): number => (typeof v === "number" ? v : fallback)
/** A decimal string or number as a bigint. */
const big = (v: unknown, fallback = 0n): bigint =>
  typeof v === "string" && /^-?\d+$/.test(v)
    ? BigInt(v)
    : typeof v === "number"
    ? BigInt(v)
    : fallback
const opt = <T>(v: unknown, f: (x: unknown) => T): T | undefined =>
  v === undefined || v === null ? undefined : f(v)

const BLOCKS: Readonly<Record<string, WithdrawBlock>> = {
  buffer: "buffer",
  open_transactions: "openTransactions",
  pending_deposit: "pendingDeposit",
  shortfall: "shortfall",
  exit_requested: "exitRequested",
  withdrawal_open: "withdrawalOpen",
}

/** Reads GET /config. */
export function parseConfig(v: unknown): CardConfig {
  const j = obj(v)
  const caps = obj(j.defaultCaps)
  return {
    pca: text(j.pca),
    recordRegistry: text(j.recordRegistry),
    cosignerRegistry: text(j.cosignerRegistry),
    vaultClassId: text(j.vaultClassId),
    rateCap: big(j.rateCap),
    token: text(j.token),
    cardSystem: opt(j.cardSystem, text),
    programCeiling: big(j.programCeiling),
    defaultCaps: { perTxn: big(caps.perTxn), perDay: big(caps.perDay) },
  }
}

/** Reads one card of GET /cards. */
/** A card or transaction hash: the Card System sends a decimal string; `0x` marks hex. */
const hashOf = (v: unknown): bigint =>
  typeof v !== "string" || v === ""
    ? 0n
    : v.startsWith("0x")
    ? hexToBigint(v)
    : /^\d+$/.test(v)
    ? BigInt(v)
    : hexToBigint(v)

export function parseCard(v: unknown): CardRow {
  const j = obj(v)
  // The Card System nests the lock flags in `locks`; older shapes put them at the top.
  const locks = obj(j.locks)
  const status = text(j.status)
  const lock = text(locks.provider ?? j.providerLock, "none")
  return {
    id: text(j.id),
    last4: text(j.last4),
    status: status === "active" || status === "cancelled" ? status : "issuing",
    userLock: (locks.user ?? j.userLock) === true,
    providerLock: lock === "liftable" || lock === "final" ? lock : "none",
    systemLock: (locks.system ?? j.systemLock) === true,
    vault: text(j.vault),
    cardHash: hashOf(j.cardHash),
    issuedAt: num(j.issuedAt),
    activeFrom: opt(j.activeFrom, num),
    retiredFrom: opt(j.retiredFrom, num),
    replacedBy: opt(j.replacedBy, text),
  }
}

/** Reads GET /vaults/:vault/summary. */
export function parseSummary(v: unknown): VaultSummary {
  const j = obj(v)
  const caps = obj(j.caps)
  const pending = opt(j.pendingCaps, obj)
  const pendingCaps: PendingCaps | undefined = pending && {
    perTxn: big(pending.perTxn),
    perDay: big(pending.perDay),
    from: num(pending.from),
  }
  return {
    available: big(j.available),
    final: big(j.final),
    backing: big(j.backing),
    owed: big(j.owed),
    buffer: big(j.buffer),
    withdrawable: big(j.withdrawable),
    pendingDeposits: list(j.pendingDeposits).map((d): PendingDeposit => {
      const x = obj(d)
      return { amount: big(x.amount), availableAt: num(x.availableAt) }
    }),
    reasons: list(j.reasons).map((r) => BLOCKS[text(r)] ?? "other"),
    caps: { perTxn: big(caps.perTxn), perDay: big(caps.perDay) },
    pendingCaps,
    shortfall: big(j.shortfall),
    exit: opt(j.exit, (e) => {
      const x = obj(e)
      return { amount: big(x.amount), payoutAt: num(x.payoutAt), paidOut: big(x.paidOut) }
    }),
  }
}

const STATUSES: readonly TxnStatus[] = ["pending", "settled", "declined", "reversed", "refunded"]

/** Reads one row of GET /vaults/:vault/transactions. */
export function parseTransaction(v: unknown): CardTransaction {
  const j = obj(v)
  const merchant = obj(j.merchant)
  const status = text(j.status)
  return {
    id: text(j.id),
    cardId: text(j.cardId),
    at: num(j.at),
    status: STATUSES.find((s) => s === status) ?? "pending",
    amountCents: big(j.amount),
    merchant: text(merchant.name, text(j.merchant)),
    category: text(merchant.category),
    localAmount: opt(merchant.localAmount, text),
    localCurrency: opt(merchant.localCurrency, text),
    fxFeeCents: opt(merchant.fxFee, big),
    declineReason: opt(j.declineReason, text),
    duringLock: j.duringLock === true,
  }
}

/** The co-signer's key sits in registry slot 1 unless the answer says another. */
const COSIGNER_SLOT = 1

/** Reads a withdraw co-signature. */
export function parseWithdrawCosign(v: unknown): WithdrawCosign {
  const j = obj(v)
  return {
    amount: big(j.amount),
    nonce: big(j.nonce),
    expiry: big(j.expiry),
    keySlot: num(j.keySlot, COSIGNER_SLOT),
    sig: unhex(text(j.sig)),
  }
}

/** Reads an add-card co-signature. */
export function parseAddCardCosign(v: unknown): AddCardCosign {
  const j = obj(v)
  return {
    cardHash: hashOf(j.cardHash),
    retire: hashOf(j.retire),
    nonce: big(j.nonce),
    expiry: big(j.expiry),
    keySlot: num(j.keySlot, COSIGNER_SLOT),
    sig: unhex(text(j.sig)),
  }
}

/** Reads one item of GET /vaults/:vault/shortfalls. */
export function parseShortfall(v: unknown): Shortfall {
  const j = obj(v)
  const r = obj(j.signedRecord)
  const rec = obj(r.record)
  return {
    txnId: text(j.txnId),
    amount: big(j.amount),
    record: {
      version: 1,
      card: hexToBigint(text(rec.card, "0")),
      txn: hexToBigint(text(rec.txn, "0")),
      authTime: big(rec.authTime),
      debited: big(rec.debited),
      credited: big(rec.credited),
      issuedAt: big(rec.issuedAt),
      sig: unhex(text(r.sig)),
      keySlot: num(r.keySlot),
    },
  }
}

/** Reads one event of GET /notifications. */
export function parseNotice(v: unknown): CardNotice {
  const j = obj(v)
  const data: Record<string, string> = {}
  for (const [k, value] of Object.entries(obj(j.data)))
    if (typeof value === "string" || typeof value === "number") data[k] = String(value)
  return {
    id: text(j.id),
    at: num(j.at),
    kind: text(j.kind),
    cardId: opt(j.cardId, text),
    data,
  }
}

const APPLICATION: readonly ApplicationStatus[] = ["pending", "approved", "declined", "issued"]

/** Reads GET /applications. A 404 reads as no application. */
export function parseApplication(v: unknown): CardApplication {
  const j = obj(v)
  const status = text(j.status)
  return {
    status: APPLICATION.find((s) => s === status) ?? "none",
    canCorrect: j.canCorrect === true,
  }
}

export interface CardApi {
  health(): Promise<void>
  salt(): Promise<AuthSalt>
  bind(request: BindRequest): Promise<void>
  config(): Promise<CardConfig>
  application(): Promise<CardApplication>
  apply(request: ApplicationRequest, correct?: boolean): Promise<void>
  /** Changes the phone and email the provider holds; the Card System stores neither. */
  updateContact(contact: { phone: string; email: string }): Promise<void>
  /** Card events since a unix time, for the bell. */
  notifications(since: number): Promise<readonly CardNotice[]>
  announceVault(vault: string, index: number): Promise<void>
  issue(vault: string): Promise<CardRow>
  cosignAddCard(cardId: string, vault: string, retireCardHash?: bigint): Promise<AddCardCosign>
  registerVault(
    vault: string,
    request: { vaultSecret: string; instance: unknown; keep: boolean },
  ): Promise<void>
  cards(): Promise<readonly CardRow[]>
  setLock(cardId: string, locked: boolean): Promise<void>
  replace(cardId: string): Promise<CardRow>
  cancel(cardId: string): Promise<void>
  reportFraud(cardId: string): Promise<void>
  summary(vault: string): Promise<VaultSummary>
  transactions(vault: string): Promise<readonly CardTransaction[]>
  cosignWithdraw(vault: string, amount: bigint): Promise<WithdrawCosign>
  shortfalls(vault: string): Promise<readonly Shortfall[]>
  /** A tier 2 route: always refused with `card.unavailable` until the program offers it. */
  tier2(route: Tier2Route, cardId?: string): Promise<never>
}

/** The tier 2 routes of interfaces.md 5. */
export type Tier2Route = "kyc" | "eligibility" | "details" | "provision" | "dispute" | "documents"

const TIER2_PATH: Record<Tier2Route, (card: string) => string> = {
  kyc: () => "/kyc/zkpassport",
  eligibility: () => "/eligibility",
  details: (c) => `/cards/${c}/details-token`,
  provision: (c) => `/cards/${c}/provision`,
  dispute: (c) => `/cards/${c}/dispute`,
  documents: () => "/documents",
}

export function createCardApi(deps: CardApiDeps): CardApi {
  const base = deps.baseUrl.replace(/\/$/, "")

  async function call(
    method: "GET" | "POST" | "PUT",
    path: string,
    opts: { body?: unknown; signed?: boolean } = {},
  ): Promise<unknown> {
    const body = opts.body === undefined ? "" : JSON.stringify(opts.body)
    const headers: Record<string, string> = { accept: "application/json" }
    if (body) headers["content-type"] = "application/json"
    if (opts.signed !== false) {
      const key = await deps.authKey()
      if (!key) throw new WalletError("card.unbound", "no card auth key")
      const ts = Math.floor(deps.now() / 1000)
      headers["x-card-auth"] = cardAuthHeader(key, {
        account: deps.account(),
        method,
        path,
        body,
        ts,
      })
    }
    let res: Response
    try {
      res = await deps.fetch(`${base}${path}`, { method, headers, body: body || undefined })
    } catch (e) {
      throw new WalletError("card.apiFailed", `${method} ${path}`, { cause: e })
    }
    const json: unknown = (await bestEffort("card.apiFailed", res.json())) ?? {}
    if (res.ok) return json
    const err = obj(json)
    const code = text(err.code, text(err.reason))
    if (res.status === 501) throw new WalletError("card.unavailable", code)
    if (res.status === 409) throw new WalletError("card.refused", code, { data: { reason: code } })
    if (res.status === 401 || res.status === 403) throw new WalletError("card.unbound", code)
    throw new WalletError("card.apiFailed", `${method} ${path} ${res.status} ${code}`)
  }

  const get = (path: string) => call("GET", path)
  const post = (path: string, body?: unknown) => call("POST", path, { body })
  const enc = encodeURIComponent

  return {
    async health() {
      await call("GET", "/health", { signed: false })
    },
    async salt() {
      const j = obj(
        await call("GET", `/auth/salt?account=${enc(deps.account())}`, { signed: false }),
      )
      return { salt: unhex(text(j.salt)), epoch: num(j.epoch) }
    },
    async bind(request) {
      await call("POST", "/auth/bind", { body: request, signed: false })
    },
    async config() {
      return parseConfig(await get("/config"))
    },
    async application() {
      try {
        return parseApplication(await get("/applications"))
      } catch (e) {
        if (e instanceof WalletError && e.code === "card.apiFailed" && /404/.test(e.detail ?? ""))
          return { status: "none", canCorrect: false }
        throw e
      }
    },
    async apply(request, correct = false) {
      await call(correct ? "PUT" : "POST", "/applications", { body: request })
    },
    async updateContact(contact) {
      await call("PUT", "/applications/contact", { body: contact })
    },
    async notifications(since) {
      const j = await get(`/notifications?since=${since}`)
      return list(Array.isArray(j) ? j : obj(j).items).map(parseNotice)
    },
    async announceVault(vault, index) {
      await post("/vaults", { vault, index })
    },
    async issue(vault) {
      return parseCard(obj(await post("/cards/issue", { vault })).card)
    },
    async cosignAddCard(cardId, vault, retireCardHash) {
      const body =
        retireCardHash === undefined || retireCardHash === 0n
          ? { vault }
          : { vault, retireCardHash: `0x${retireCardHash.toString(16)}` }
      return parseAddCardCosign(await post(`/cards/${enc(cardId)}/cosign-add`, body))
    },
    async registerVault(vault, request) {
      await post(`/vaults/${enc(vault)}/register`, request)
    },
    async cards() {
      const j = await get("/cards")
      return list(Array.isArray(j) ? j : obj(j).cards).map(parseCard)
    },
    async setLock(cardId, locked) {
      await post(`/cards/${enc(cardId)}/${locked ? "lock" : "unlock"}`)
    },
    async replace(cardId) {
      return parseCard(obj(await post(`/cards/${enc(cardId)}/replace`)).card)
    },
    async cancel(cardId) {
      await post(`/cards/${enc(cardId)}/cancel`)
    },
    async reportFraud(cardId) {
      await post(`/cards/${enc(cardId)}/report-fraud`)
    },
    async summary(vault) {
      return parseSummary(await get(`/vaults/${enc(vault)}/summary`))
    },
    async transactions(vault) {
      const j = await get(`/vaults/${enc(vault)}/transactions`)
      return list(Array.isArray(j) ? j : obj(j).items).map(parseTransaction)
    },
    async cosignWithdraw(vault, amount) {
      return parseWithdrawCosign(
        await post(`/vaults/${enc(vault)}/withdraw-cosign`, { amount: amount.toString() }),
      )
    },
    async shortfalls(vault) {
      return list(obj(await get(`/vaults/${enc(vault)}/shortfalls`)).items).map(parseShortfall)
    },
    async tier2(route, cardId = "") {
      await post(TIER2_PATH[route](cardId))
      throw new WalletError("card.unavailable", route)
    },
  }
}
