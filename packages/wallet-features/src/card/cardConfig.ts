/** The Card tab's settings, read from the build environment. Everything is off or local by default. */
export interface CardProgramJson {
  /** The Oxide token's L2 address. */
  token: string
  /** The Batcher: the one account a Vault pays to. */
  settlement: string
  signerRegistry: string
  cosigner: { x: string; y: string }
  /** The Vault Manager's L2 addresses, registered as note senders. */
  senders?: string[]
  /** Default caps in token base units, as decimal strings. */
  caps: { perTxn: string; perDay: string }
}

export interface CardConfig {
  /** Shows the Card tab. `VITE_CARD_ENABLED=true`. */
  enabled: boolean
  /** The card-api. `VITE_CARD_API_URL`; local default. */
  apiUrl: string
  /** The provider simulator. `VITE_CARD_SIM_URL`; local default. */
  simulatorUrl: string
  /** Shows the sandbox panel. `VITE_CARD_SANDBOX=true`: test mode only. */
  sandbox: boolean
  /** ISO country codes where cards are offered. `VITE_CARD_COUNTRIES`, comma separated. */
  countries: readonly string[]
  /** The disclosures version the user accepts. `VITE_CARD_TERMS_VERSION`. */
  termsVersion: string
  /** The program values a Vault is built with. `VITE_CARD_PROGRAM`, JSON. Absent: not configured. */
  program: CardProgramJson | undefined
}

export const DEFAULT_CARD_API = "http://127.0.0.1:21110"
export const DEFAULT_CARD_SIM = "http://127.0.0.1:21150"

type Env = Readonly<Record<string, string | undefined>>

function parseProgram(raw: string | undefined): CardProgramJson | undefined {
  if (!raw) return undefined
  try {
    const p = JSON.parse(raw) as Partial<CardProgramJson>
    const ok =
      typeof p.token === "string" &&
      typeof p.settlement === "string" &&
      typeof p.signerRegistry === "string" &&
      typeof p.cosigner?.x === "string" &&
      typeof p.cosigner.y === "string" &&
      typeof p.caps?.perTxn === "string" &&
      typeof p.caps.perDay === "string"
    return ok ? (p as CardProgramJson) : undefined
  } catch {
    return undefined
  }
}

/** Reads the settings from `import.meta.env`'s card keys. */
export function parseCardConfig(env: Env): CardConfig {
  const countries = (env.VITE_CARD_COUNTRIES ?? "MX")
    .split(",")
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean)
  return {
    enabled: env.VITE_CARD_ENABLED === "true",
    apiUrl: env.VITE_CARD_API_URL || DEFAULT_CARD_API,
    simulatorUrl: env.VITE_CARD_SIM_URL || DEFAULT_CARD_SIM,
    sandbox: env.VITE_CARD_SANDBOX === "true",
    countries,
    termsVersion: env.VITE_CARD_TERMS_VERSION || "2026-12",
    program: parseProgram(env.VITE_CARD_PROGRAM),
  }
}
