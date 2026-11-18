/**
 * payDetailsCodec — the account's ways to get paid outside zk.money, as the bytes of its pay-details
 * link record. The record is a CBOR array `[format, lastId, [method, …]]`, and each method is
 * `[id, kind, …fields]`. A method keeps its id (1–255) across edits, so a request link names the
 * methods it shows by id. `lastId` is the highest id the account ever gave, so a removed method's id
 * never names a new one in a link sent before.
 *
 * Decode is fail-closed for the kinds this build knows: a wrong-typed, empty or oversized field
 * rejects the whole record. A method of a kind only a newer build knows is skipped.
 */
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { plainText } from "@obsidion/core/text"
import { MAX_LINK_RECORD_BYTES } from "@obsidion/sdk"

export type CryptoNetwork = "evm" | "bitcoin" | "solana"

export type AppKind = "revolut" | "venmo" | "paypal"

export type PayMethod =
  | { id: number; kind: "iban"; name: string; iban: string; bic?: string }
  | { id: number; kind: "usBank"; name: string; routing: string; account: string }
  /** Bank details in any other format, such as a UK sort code or a Czech account number. */
  | { id: number; kind: "bank"; name: string; country: string; details: string }
  | { id: number; kind: AppKind; handle: string }
  | { id: number; kind: "crypto"; network: CryptoNetwork; address: string }
  | { id: number; kind: "other"; label: string; details: string }

export interface PayDetails {
  /** The highest id any method of the account was given, removed ones included. */
  lastId: number
  methods: readonly PayMethod[]
}

/** What a request link carries: the record's seed and the ids of the methods it shows. */
export interface PayDetailsRef {
  /** 0x-hex, 16 bytes. */
  seed: string
  methods: readonly number[]
}

export class PayDetailsDecodeError extends Error {
  constructor() {
    super("Invalid pay details")
    this.name = "PayDetailsDecodeError"
  }
}

export class PayDetailsEncodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "PayDetailsEncodeError"
  }
}

const FORMAT = 1
export const MAX_PAY_METHODS = 32
const MAX_METHOD_ID = 255

const KIND_CODES = {
  iban: 1,
  usBank: 2,
  bank: 3,
  revolut: 4,
  venmo: 5,
  paypal: 6,
  crypto: 7,
  other: 8,
} as const satisfies Record<PayMethod["kind"], number>

const NETWORK_CODES = { evm: 1, bitcoin: 2, solana: 3 } as const satisfies Record<
  CryptoNetwork,
  number
>

/** Longest text each field takes, in characters. */
export const PAY_FIELD_MAX = {
  name: 70,
  iban: 34,
  bic: 11,
  routing: 9,
  account: 17,
  country: 2,
  details: 200,
  handle: 64,
  address: 128,
  label: 32,
} as const

type Field = keyof typeof PAY_FIELD_MAX

function fieldsOf(method: PayMethod): unknown[] {
  switch (method.kind) {
    case "iban":
      return method.bic === undefined
        ? [method.name, method.iban]
        : [method.name, method.iban, method.bic]
    case "usBank":
      return [method.name, method.routing, method.account]
    case "bank":
      return [method.name, method.country, method.details]
    case "revolut":
    case "venmo":
    case "paypal":
      return [method.handle]
    case "crypto":
      return [NETWORK_CODES[method.network], method.address]
    case "other":
      return [method.label, method.details]
  }
}

const TEXT_FIELDS: Record<PayMethod["kind"], readonly Field[]> = {
  iban: ["name", "iban", "bic"],
  usBank: ["name", "routing", "account"],
  bank: ["name", "country", "details"],
  revolut: ["handle"],
  venmo: ["handle"],
  paypal: ["handle"],
  crypto: ["address"],
  other: ["label", "details"],
}

function checkText(value: unknown, field: Field): string {
  if (typeof value !== "string" || value.length === 0 || value.length > PAY_FIELD_MAX[field]) {
    throw new PayDetailsEncodeError(`Invalid ${field}`)
  }
  return value
}

function checkLastId(lastId: number): void {
  if (!Number.isInteger(lastId) || lastId < 0 || lastId > MAX_METHOD_ID) {
    throw new PayDetailsEncodeError("Invalid last id")
  }
}

function checkId(id: number): void {
  if (!Number.isInteger(id) || id < 1 || id > MAX_METHOD_ID) {
    throw new PayDetailsEncodeError("Invalid method id")
  }
}

export function encodePayDetails(details: PayDetails): Uint8Array {
  if (details.methods.length > MAX_PAY_METHODS) throw new PayDetailsEncodeError("Too many methods")
  checkLastId(details.lastId)
  const ids = new Set<number>()
  const methods = details.methods.map((method) => {
    checkId(method.id)
    if (method.id > details.lastId) throw new PayDetailsEncodeError("Method id past the last id")
    if (ids.has(method.id)) throw new PayDetailsEncodeError("Duplicate method id")
    ids.add(method.id)
    for (const field of TEXT_FIELDS[method.kind]) {
      const value = (method as unknown as Record<string, unknown>)[field]
      if (field === "bic" && value === undefined) continue
      checkText(value, field)
    }
    return [method.id, KIND_CODES[method.kind], ...fieldsOf(method)]
  })
  const bytes = new Uint8Array(cborEncode([FORMAT, details.lastId, methods]))
  if (bytes.length > MAX_LINK_RECORD_BYTES) throw new PayDetailsEncodeError("Too long")
  return bytes
}

function readText(value: unknown, field: Field): string {
  if (typeof value !== "string" || value.length === 0 || value.length > PAY_FIELD_MAX[field]) {
    throw new PayDetailsDecodeError()
  }
  return plainText(value)
}

const KINDS = Object.fromEntries(
  Object.entries(KIND_CODES).map(([kind, code]) => [code, kind as PayMethod["kind"]]),
) as Record<number, PayMethod["kind"]>

const NETWORKS = Object.fromEntries(
  Object.entries(NETWORK_CODES).map(([network, code]) => [code, network as CryptoNetwork]),
) as Record<number, CryptoNetwork>

function decodeMethod(id: number, kind: PayMethod["kind"], fields: unknown[]): PayMethod {
  const size = (min: number, max = min) => {
    if (fields.length < min || fields.length > max) throw new PayDetailsDecodeError()
  }
  switch (kind) {
    case "iban": {
      size(2, 3)
      const method: PayMethod = {
        id,
        kind,
        name: readText(fields[0], "name"),
        iban: readText(fields[1], "iban"),
      }
      return fields.length === 3 ? { ...method, bic: readText(fields[2], "bic") } : method
    }
    case "usBank":
      size(3)
      return {
        id,
        kind,
        name: readText(fields[0], "name"),
        routing: readText(fields[1], "routing"),
        account: readText(fields[2], "account"),
      }
    case "bank":
      size(3)
      return {
        id,
        kind,
        name: readText(fields[0], "name"),
        country: readText(fields[1], "country"),
        details: readText(fields[2], "details"),
      }
    case "revolut":
    case "venmo":
    case "paypal":
      size(1)
      return { id, kind, handle: readText(fields[0], "handle") }
    case "crypto": {
      size(2)
      const network = typeof fields[0] === "number" ? NETWORKS[fields[0]] : undefined
      if (!network) throw new PayDetailsDecodeError()
      return { id, kind, network, address: readText(fields[1], "address") }
    }
    case "other":
      size(2)
      return {
        id,
        kind,
        label: readText(fields[0], "label"),
        details: readText(fields[1], "details"),
      }
  }
}

export function decodePayDetails(bytes: Uint8Array): PayDetails {
  if (bytes.length === 0 || bytes.length > MAX_LINK_RECORD_BYTES) throw new PayDetailsDecodeError()
  let decoded: unknown
  try {
    decoded = cborDecode(bytes)
  } catch {
    throw new PayDetailsDecodeError()
  }
  if (!Array.isArray(decoded) || decoded.length !== 3 || decoded[0] !== FORMAT) {
    throw new PayDetailsDecodeError()
  }
  const lastId: unknown = decoded[1]
  if (
    typeof lastId !== "number" ||
    !Number.isInteger(lastId) ||
    lastId < 0 ||
    lastId > MAX_METHOD_ID
  ) {
    throw new PayDetailsDecodeError()
  }
  const entries: unknown = decoded[2]
  if (!Array.isArray(entries) || entries.length > MAX_PAY_METHODS) throw new PayDetailsDecodeError()
  const ids = new Set<number>()
  const methods: PayMethod[] = []
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length < 2) throw new PayDetailsDecodeError()
    const [id, code, ...fields] = entry as unknown[]
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > lastId) {
      throw new PayDetailsDecodeError()
    }
    if (typeof code !== "number" || !Number.isInteger(code)) throw new PayDetailsDecodeError()
    if (ids.has(id)) throw new PayDetailsDecodeError()
    ids.add(id)
    const kind = KINDS[code]
    if (kind) methods.push(decodeMethod(id, kind, fields))
  }
  return { lastId, methods }
}

/** The methods a request shows, in the order it names them; one the record no longer holds is left out. */
export function methodsFor(details: PayDetails, ids: readonly number[]): PayMethod[] {
  const byId = new Map(details.methods.map((method) => [method.id, method]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}
