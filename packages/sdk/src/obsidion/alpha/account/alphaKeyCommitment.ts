import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  computePasskeyHash,
  computePasskeySetImmutablesHash,
  passkeySetSlots,
} from "@oxide/oxide-lib/account_address.js"
import type { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js"

/** The 64-byte x‖y key as lowercase hex without a prefix; throws on anything else. */
export function normalizePubkeyHex(pubkeyHex: string): string {
  const raw = pubkeyHex.replace(/^0x/i, "").toLowerCase()
  if (!/^[0-9a-f]{128}$/.test(raw))
    throw new Error("alphaKeyCommitment: expected a 64-byte x||y key as hex")
  return raw
}

/** The x‖y hex of an auth provider's signing key, the shape every address derivation takes. */
export async function pubkeyHexOf(provider: AlphaAuthProvider): Promise<string> {
  const [x, y] = await provider.getPubkeys()
  return Buffer.concat([x, y]).toString("hex")
}

/** Oxide's eight-slot account format with only the wallet's signing key populated. */
export async function alphaPasskeySlots(pubkeyHex: string): Promise<Fr[]> {
  const raw = Buffer.from(normalizePubkeyHex(pubkeyHex), "hex")
  return passkeySetSlots([
    await computePasskeyHash({ x: raw.subarray(0, 32), y: raw.subarray(32) }),
  ])
}

/** The account's immutable commitment to its singleton passkey set. */
export async function alphaKeyCommitment(pubkeyHex: string): Promise<Fr> {
  return computePasskeySetImmutablesHash(await alphaPasskeySlots(pubkeyHex))
}
