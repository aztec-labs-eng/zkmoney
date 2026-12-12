import { WalletError } from "@obsidion/core/errors"

/**
 * What a build needs to reach a Card System deployment. The front reads it from its build or its profile and passes
 * it in: this package reads no environment. Addresses and fields are 0x-hex. Caps are token base units as decimals.
 */
export interface CardConfig {
  apiUrl: string
  cosignerUrl: string
  /** The Vault Manager's RSA-OAEP public key, SPKI DER in base64. */
  vaultManagerKey: string
  /** The settlement account: the Batcher's address. */
  settlement: string
  signerRegistry: string
  /** The hash of the Co-signer's public key, as the Vault names it. */
  cosignerKeyHash: string
  /** The Signer image a new Vault trusts. */
  signerImage: string
  /** The starting caps of a new Vault. */
  caps: { txn: string; day: string }
}

const FIELDS = [
  "apiUrl",
  "cosignerUrl",
  "vaultManagerKey",
  "settlement",
  "signerRegistry",
  "cosignerKeyHash",
  "signerImage",
] as const

/** Parses the JSON of a card config. A missing field is an error that names it, never a default. */
export function parseCardConfig(json: string | undefined): CardConfig {
  if (!json) throw new WalletError("invariant", "card config is missing")
  const value = JSON.parse(json) as Partial<CardConfig>
  for (const field of FIELDS) {
    if (typeof value[field] !== "string" || value[field] === "") {
      throw new WalletError("invariant", `card config has no ${field}`)
    }
  }
  if (!value.caps || typeof value.caps.txn !== "string" || typeof value.caps.day !== "string") {
    throw new WalletError("invariant", "card config has no caps")
  }
  return value as CardConfig
}
