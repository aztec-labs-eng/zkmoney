/**
 * payDetailsCodec — the account's ways to get paid outside zk.money, as the bytes of its pay-details
 * link record. The record is a CBOR array "[format, lastId, [method, …]]", and each method is
 * "[id, kind, …fields]". A method keeps its id (1–255) across edits, so a request or a split names
 * the methods it shows by id. "lastId" is the highest id the account ever gave, so a removed
 * method's id never names a new one in a link sent before.
 *
 *   bank:   [id, 1, country, holder name, format code, …the format's fields, "" for an absent optional]
 *   app:    [id, 2, app code, handle]
 *   crypto: [id, 3, network code, address]
 *   other:  [id, 4, label, details]
 *
 * Decode is fail-closed for what this build knows: a wrong-typed, empty or oversized field rejects
 * the whole record. A method of a kind, bank format or app only a newer build knows is skipped.
 */
import { encode as cborEncode, decode as cborDecode } from "cbor-x"
import { plainText } from "@obsidion/core/text"
import { MAX_LINK_RECORD_BYTES } from "@obsidion/sdk"
import { WalletError } from "../../engine/errors"
import {
  BANK_FORMATS,
  bankFormatByCode,
  isBankCountry,
  type BankFieldKey,
  type BankFormatId,
} from "./bankFormats"
import { PAY_APPS, payAppByCode, type PayApp } from "./payApps"

export type CryptoNetwork = "evm" | "bitcoin" | "solana"

export type BankFields = Partial<Record<BankFieldKey, string>>

export type PayMethod =
  | {
      id: number
      kind: "bank"
      /** ISO 3166 alpha-2. */
      country: string
      /** The account holder's name. */
      name: string
      format: BankFormatId
      fields: BankFields
    }
  | { id: number; kind: "app"; app: PayApp; handle: string }
  | { id: number; kind: "crypto"; network: CryptoNetwork; address: string }
  | { id: number; kind: "other"; label: string; details: string }

export interface PayDetails {
  /** The highest id any method of the account was given, removed ones included. */
  lastId: number
  methods: readonly PayMethod[]
}

/** What a request or a split carries: the record's seed and the ids of the methods it shows. */
export interface PayDetailsRef {
  /** 0x-hex, 16 bytes. */
  seed: string
  methods: readonly number[]
}

const FORMAT = 1
export const MAX_PAY_METHODS = 16
export const MAX_METHOD_ID = 255

const KIND_CODES = { bank: 1, app: 2, crypto: 3, other: 4 } as const satisfies Record<
  PayMethod["kind"],
  number
>

const NETWORK_CODES = { evm: 1, bitcoin: 2, solana: 3 } as const satisfies Record<
  CryptoNetwork,
  number
>

/** Longest text each non-bank field takes, in characters. */
export const PAY_FIELD_MAX = {
  name: 70,
  handle: 64,
  address: 128,
  label: 32,
  details: 200,
} as const

const INVALID = "invalid pay details"

const invalid = (detail: string): never => {
  throw new WalletError("payDetails.invalid", detail)
}

const fits = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max

const isId = (id: unknown, lastId: number): id is number =>
  typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= lastId

function bankValues(method: Extract<PayMethod, { kind: "bank" }>): string[] {
  return BANK_FORMATS[method.format].fields.map((field) => {
    const value = method.fields[field.key] ?? ""
    if (value === "" && field.optional) return ""
    if (!fits(value, field.max)) invalid("bank field " + field.key)
    return value
  })
}

function encodeMethod(method: PayMethod): unknown[] {
  const head = [method.id, KIND_CODES[method.kind]]
  switch (method.kind) {
    case "bank":
      if (!isBankCountry(method.country)) invalid("bank country")
      if (!fits(method.name, PAY_FIELD_MAX.name)) invalid("bank holder")
      return [
        ...head,
        method.country,
        method.name,
        BANK_FORMATS[method.format].code,
        ...bankValues(method),
      ]
    case "app":
      if (!fits(method.handle, PAY_FIELD_MAX.handle)) invalid("app handle")
      return [...head, PAY_APPS[method.app].code, method.handle]
    case "crypto":
      if (!fits(method.address, PAY_FIELD_MAX.address)) invalid("crypto address")
      return [...head, NETWORK_CODES[method.network], method.address]
    case "other":
      if (!fits(method.label, PAY_FIELD_MAX.label) || !fits(method.details, PAY_FIELD_MAX.details))
        invalid("other method")
      return [...head, method.label, method.details]
  }
}

export function encodePayDetails(details: PayDetails): Uint8Array {
  const { lastId, methods } = details
  if (methods.length > MAX_PAY_METHODS) invalid("too many methods")
  if (!Number.isInteger(lastId) || lastId < 0 || lastId > MAX_METHOD_ID) invalid("last id")
  const ids = new Set<number>()
  const entries = methods.map((method) => {
    if (!isId(method.id, lastId) || ids.has(method.id)) invalid("method id")
    ids.add(method.id)
    return encodeMethod(method)
  })
  const bytes = new Uint8Array(cborEncode([FORMAT, lastId, entries]))
  if (bytes.length > MAX_LINK_RECORD_BYTES) invalid("too long")
  return bytes
}

const NETWORKS = Object.fromEntries(
  Object.entries(NETWORK_CODES).map(([network, code]) => [code, network as CryptoNetwork]),
) as Partial<Record<number, CryptoNetwork>>

function readText(value: unknown, max: number): string {
  if (!fits(value, max)) invalid(INVALID)
  return plainText(value as string)
}

/** The method an entry holds, or undefined for one only a newer build knows. */
function decodeMethod(id: number, code: unknown, fields: unknown[]): PayMethod | undefined {
  const size = (n: number) => {
    if (fields.length !== n) invalid(INVALID)
  }
  switch (code) {
    case KIND_CODES.bank: {
      const [country, name, formatCode, ...values] = fields
      if (typeof country !== "string" || !isBankCountry(country)) invalid(INVALID)
      if (typeof formatCode !== "number") invalid(INVALID)
      const format = bankFormatByCode(formatCode as number)
      if (!format) return undefined
      if (values.length !== format.fields.length) invalid(INVALID)
      const bankFields: BankFields = {}
      format.fields.forEach((field, i) => {
        const value = values[i]
        if (value === "" && field.optional) return
        bankFields[field.key] = readText(value, field.max)
      })
      return {
        id,
        kind: "bank",
        country: country as string,
        name: readText(name, PAY_FIELD_MAX.name),
        format: format.id,
        fields: bankFields,
      }
    }
    case KIND_CODES.app: {
      size(2)
      if (typeof fields[0] !== "number") invalid(INVALID)
      const app = payAppByCode(fields[0] as number)
      if (!app) return undefined
      return { id, kind: "app", app, handle: readText(fields[1], PAY_FIELD_MAX.handle) }
    }
    case KIND_CODES.crypto: {
      size(2)
      const network = typeof fields[0] === "number" ? NETWORKS[fields[0]] : undefined
      if (!network) return invalid(INVALID)
      return { id, kind: "crypto", network, address: readText(fields[1], PAY_FIELD_MAX.address) }
    }
    case KIND_CODES.other:
      size(2)
      return {
        id,
        kind: "other",
        label: readText(fields[0], PAY_FIELD_MAX.label),
        details: readText(fields[1], PAY_FIELD_MAX.details),
      }
    default:
      if (typeof code !== "number" || !Number.isInteger(code)) invalid(INVALID)
      return undefined
  }
}

export function decodePayDetails(bytes: Uint8Array): PayDetails {
  if (bytes.length === 0 || bytes.length > MAX_LINK_RECORD_BYTES) invalid(INVALID)
  let decoded: unknown
  try {
    decoded = cborDecode(bytes)
  } catch (cause) {
    throw new WalletError("payDetails.invalid", INVALID, { cause })
  }
  if (!Array.isArray(decoded) || decoded.length !== 3 || decoded[0] !== FORMAT) invalid(INVALID)
  const [, lastId, entries] = decoded as unknown[]
  if (
    typeof lastId !== "number" ||
    !Number.isInteger(lastId) ||
    lastId < 0 ||
    lastId > MAX_METHOD_ID
  )
    invalid(INVALID)
  if (!Array.isArray(entries) || entries.length > MAX_PAY_METHODS) invalid(INVALID)
  const ids = new Set<number>()
  const methods: PayMethod[] = []
  for (const entry of entries as unknown[]) {
    if (!Array.isArray(entry) || entry.length < 2) invalid(INVALID)
    const [id, code, ...fields] = entry as unknown[]
    if (!isId(id, lastId as number) || ids.has(id)) invalid(INVALID)
    ids.add(id as number)
    const method = decodeMethod(id as number, code, fields)
    if (method) methods.push(method)
  }
  return { lastId: lastId as number, methods }
}

/** The methods a request shows, in the order it names them; one the record no longer holds is left out. */
export function methodsFor(details: PayDetails, ids: readonly number[]): PayMethod[] {
  const byId = new Map(details.methods.map((method) => [method.id, method]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}
