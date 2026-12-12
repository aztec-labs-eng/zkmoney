/**
 * What the card section needs of its deployment: the two service URLs and the Card System contracts
 * every Vault names. A build gives it as one JSON text (`VITE_CARD_CONFIG`); a build with none has
 * no card section.
 */

/** A point of the Grumpkin curve, as `0x` hex or decimal text. */
export interface CardPoint {
  x: string
  y: string
}

export interface CardConfig {
  cardApiUrl: string
  vaultApiUrl: string
  system: {
    batcher: string
    signerRegistry: string
    cosignerRegistry: string
    /** The token's `max_note_amount`, in base units, as decimal text. */
    maxNote: string
  }
  /** The Signer images the user accepts on a new Vault (at most four), as field text. */
  signerImages: string[]
  /** The caps of a new Vault, in base units, as decimal text. */
  defaultCaps: { perTx: string; perDay: string }
  /** The Vault Manager's public key: the Vault's privacy keys are sealed to it. */
  managerKey?: CardPoint
  /** The provider's public key (SPKI, base64): card details are encrypted to it. */
  providerKey?: string
  /** Local stack only: send the Vault's keys unsealed, for a Manager that has no private key. */
  devPlainKeys?: boolean
}

export type CardConfigResult = { ok: true; config: CardConfig } | { ok: false; reason: string }

const ADDRESS = /^0x[0-9a-fA-F]{1,64}$/
const UNITS = /^[0-9]+$/
const FIELD = /^(0x[0-9a-fA-F]{1,64}|[0-9]+)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function url(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^https?:\/\//.test(value)) throw new Error(`${name} is not an http URL`)
  return value.replace(/\/+$/, "")
}

function pattern(value: unknown, re: RegExp, name: string): string {
  if (typeof value !== "string" || !re.test(value)) throw new Error(`${name} is not valid`)
  return value
}

/** Parses the card config from its JSON text. An empty or missing text means no card section. */
export function parseCardConfig(text: string | undefined): CardConfigResult {
  if (text === undefined || text.trim() === "") return { ok: false, reason: "unset" }
  try {
    const raw: unknown = JSON.parse(text)
    if (!isRecord(raw) || !isRecord(raw.system) || !isRecord(raw.defaultCaps)) {
      throw new Error("the config has no system or defaultCaps")
    }
    const images = Array.isArray(raw.signerImages) ? raw.signerImages : []
    if (images.length > 4) throw new Error("a Vault accepts at most four Signer images")
    const config: CardConfig = {
      cardApiUrl: url(raw.cardApiUrl, "cardApiUrl"),
      vaultApiUrl: url(raw.vaultApiUrl, "vaultApiUrl"),
      system: {
        batcher: pattern(raw.system.batcher, ADDRESS, "system.batcher"),
        signerRegistry: pattern(raw.system.signerRegistry, ADDRESS, "system.signerRegistry"),
        cosignerRegistry: pattern(raw.system.cosignerRegistry, ADDRESS, "system.cosignerRegistry"),
        maxNote: pattern(raw.system.maxNote, UNITS, "system.maxNote"),
      },
      signerImages: images.map((image, i) => pattern(image, FIELD, `signerImages[${i}]`)),
      defaultCaps: {
        perTx: pattern(raw.defaultCaps.perTx, UNITS, "defaultCaps.perTx"),
        perDay: pattern(raw.defaultCaps.perDay, UNITS, "defaultCaps.perDay"),
      },
    }
    if (raw.managerKey !== undefined) {
      if (!isRecord(raw.managerKey)) throw new Error("managerKey is not a point")
      config.managerKey = {
        x: pattern(raw.managerKey.x, FIELD, "managerKey.x"),
        y: pattern(raw.managerKey.y, FIELD, "managerKey.y"),
      }
    }
    if (typeof raw.providerKey === "string") config.providerKey = raw.providerKey
    if (raw.devPlainKeys === true) config.devPlainKeys = true
    if (!config.managerKey && !config.devPlainKeys) {
      throw new Error("the config needs managerKey, or devPlainKeys on a local stack")
    }
    return { ok: true, config }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
