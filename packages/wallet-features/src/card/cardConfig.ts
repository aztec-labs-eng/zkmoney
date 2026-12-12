/**
 * What the card section needs of its deployment: the two service URLs and the Card System contracts
 * every Vault names. A build gives it as one JSON text (`VITE_CARD_CONFIG`); a build with none has
 * no card section.
 */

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
  /** The Card System accounts that send notes to a Vault, such as a card credit: their addresses. */
  senders: string[]
  /** The Signer images the user accepts on a new Vault (at most four), as field text. */
  signerImages: string[]
  /** The caps of a new Vault, in base units, as decimal text. */
  defaultCaps: { perTx: string; perDay: string }
  /**
   * The Vault Manager's X25519 public key, 32 bytes of hex. The Card API's `/config` gives it, and
   * this value stands in when the API does not: the Vault's privacy keys are sealed to it.
   */
  managerKey?: string
  /** The provider's public key (SPKI, base64): card details are encrypted to it. */
  providerKey?: string
}

export type CardConfigResult = { ok: true; config: CardConfig } | { ok: false; reason: string }

const ADDRESS = /^0x[0-9a-fA-F]{1,64}$/
const UNITS = /^[0-9]+$/
const MANAGER_KEY = /^[0-9a-fA-F]{64}$/
const FIELD = /^(0x[0-9a-fA-F]{1,64}|[0-9]+)$/

/** A config fault: its text says what is wrong, for the console. */
class CardConfigError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function url(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^https?:\/\//.test(value))
    throw new CardConfigError(`${name} is not an http URL`)
  return value.replace(/\/+$/, "")
}

function pattern(value: unknown, re: RegExp, name: string): string {
  if (typeof value !== "string" || !re.test(value))
    throw new CardConfigError(`${name} is not valid`)
  return value
}

/** Parses the card config from its JSON text. An empty or missing text means no card section. */
export function parseCardConfig(text: string | undefined): CardConfigResult {
  if (text === undefined || text.trim() === "") return { ok: false, reason: "unset" }
  try {
    const raw: unknown = JSON.parse(text)
    if (!isRecord(raw) || !isRecord(raw.system) || !isRecord(raw.defaultCaps)) {
      throw new CardConfigError("the config has no system or defaultCaps")
    }
    const images = Array.isArray(raw.signerImages) ? raw.signerImages : []
    if (images.length > 4) throw new CardConfigError("a Vault accepts at most four Signer images")
    const config: CardConfig = {
      cardApiUrl: url(raw.cardApiUrl, "cardApiUrl"),
      vaultApiUrl: url(raw.vaultApiUrl, "vaultApiUrl"),
      system: {
        batcher: pattern(raw.system.batcher, ADDRESS, "system.batcher"),
        signerRegistry: pattern(raw.system.signerRegistry, ADDRESS, "system.signerRegistry"),
        cosignerRegistry: pattern(raw.system.cosignerRegistry, ADDRESS, "system.cosignerRegistry"),
        maxNote: pattern(raw.system.maxNote, UNITS, "system.maxNote"),
      },
      senders: (Array.isArray(raw.senders) ? raw.senders : []).map((a, i) =>
        pattern(a, ADDRESS, `senders[${i}]`),
      ),
      signerImages: images.map((image, i) => pattern(image, FIELD, `signerImages[${i}]`)),
      defaultCaps: {
        perTx: pattern(raw.defaultCaps.perTx, UNITS, "defaultCaps.perTx"),
        perDay: pattern(raw.defaultCaps.perDay, UNITS, "defaultCaps.perDay"),
      },
    }
    if (raw.managerKey !== undefined) {
      config.managerKey = pattern(raw.managerKey, MANAGER_KEY, "managerKey")
    }
    if (typeof raw.providerKey === "string") config.providerKey = raw.providerKey
    return { ok: true, config }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
