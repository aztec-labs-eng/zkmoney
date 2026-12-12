import type { CardProgram } from "@obsidion/sdk"
import { WalletError } from "../errors"
import type { CardEndpoints } from "./cardClient"

/** What a build knows of the card program it talks to. */
export interface CardConfig {
  /** The on-chain half: every field changes a Vault's address. */
  program: CardProgram
  /** Earlier programs whose Vaults the account may still hold, searched on a new device. */
  earlierPrograms: readonly CardProgram[]
  endpoints: CardEndpoints
  /** The provider's RSA public key, SPKI DER in base64: card details are encrypted to it. */
  providerPublicKey: string
}

type Raw = {
  program: Record<string, string>
  earlierPrograms?: Record<string, string>[]
  endpoints: CardEndpoints
  providerPublicKey: string
}

const programOf = (raw: Record<string, string>): CardProgram => ({
  token: raw.token!,
  cardConfig: raw.cardConfig!,
  settlementAccount: raw.settlementAccount!,
  rateCap: BigInt(raw.rateCap!),
  capsTxn: BigInt(raw.capsTxn!),
  capsDay: BigInt(raw.capsDay!),
})

/** Reads the JSON a build carries, with amounts as decimal strings; any gap or bad number refuses. */
export function parseCardConfig(json: string): CardConfig {
  try {
    const raw = JSON.parse(json) as Raw
    const endpoints = raw.endpoints
    for (const url of [
      endpoints.vaultManager,
      endpoints.cardApi,
      endpoints.cosigner,
      endpoints.view,
    ])
      new URL(url, "http://relative.invalid")
    if (!raw.providerPublicKey) throw new Error("no provider public key")
    return {
      program: programOf(raw.program),
      earlierPrograms: (raw.earlierPrograms ?? []).map(programOf),
      endpoints,
      providerPublicKey: raw.providerPublicKey,
    }
  } catch (cause) {
    throw new WalletError("card.notConfigured", "card config is not valid", { cause })
  }
}
