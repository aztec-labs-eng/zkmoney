/**
 * Where the Card System is, and what its Vault release is made of. Both sides compute the same Vault
 * address from them, so a wrong value gives a Vault that the Card System refuses to register.
 */
import { WalletError } from "@obsidion/core/errors"

export interface CardConfig {
  /** Base URL of account-api and of card-api, with no trailing slash. */
  accountApiUrl: string
  cardApiUrl: string
  /** The Card System's L2 account: a note sender in the user's PXE. */
  cardSystem: string
  /** The Partner Collateral account and the Co-signer Registry of the Vault config. */
  pca: string
  registry: string
  /** Token base units per US cent (the Vault config's `units_per_cent`), as a decimal string. */
  unitsPerCent: string
  /** The provider simulator's base URL. Set only in a test environment: it turns the test panel on. */
  fakeRainUrl?: string
}

const KEYS = [
  "accountApiUrl",
  "cardApiUrl",
  "cardSystem",
  "pca",
  "registry",
  "unitsPerCent",
] as const

/** Reads the config from its JSON text, such as a build variable: undefined when there is none. */
export function parseCardConfig(text: string | undefined): CardConfig | undefined {
  if (text === undefined || text.trim() === "") return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (cause) {
    throw new WalletError("invariant", "the card config is not JSON", { cause })
  }
  const record = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<
    string,
    unknown
  >
  for (const key of KEYS) {
    if (typeof record[key] !== "string" || record[key] === "") {
      throw new WalletError("invariant", `the card config has no ${key}`)
    }
  }
  const text2 = (key: (typeof KEYS)[number]) => String(record[key])
  if (!/^[0-9]+$/.test(text2("unitsPerCent"))) {
    throw new WalletError("invariant", "the card config's unitsPerCent is not a decimal number")
  }
  return {
    accountApiUrl: text2("accountApiUrl").replace(/\/+$/, ""),
    cardApiUrl: text2("cardApiUrl").replace(/\/+$/, ""),
    cardSystem: text2("cardSystem"),
    pca: text2("pca"),
    registry: text2("registry"),
    unitsPerCent: text2("unitsPerCent"),
    ...(typeof record.fakeRainUrl === "string" && record.fakeRainUrl !== ""
      ? { fakeRainUrl: record.fakeRainUrl.replace(/\/+$/, "") }
      : {}),
  }
}
