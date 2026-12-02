import { MSK_PRF_SALT } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"

/**
 * WebAuthn PRF contextualization `K(x) = SHA-256("WebAuthn PRF" ‖ 0x00 ‖ x)`: the transform a
 * browser applies to a PRF salt before the authenticator sees it. Computed here for `eval.second`
 * so a provider that passes the salt through unchanged still lands the browser-reproducible value.
 */
export async function contextualize(canonical: Uint8Array): Promise<Uint8Array> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    throw new WalletError(
      "passkey.cryptoUnavailable",
      "WebCrypto (crypto.subtle) is required to contextualize the PRF salt",
    )
  }
  const prefix = new TextEncoder().encode("WebAuthn PRF")
  const buf = new Uint8Array(prefix.length + 1 + canonical.length)
  buf.set(prefix, 0)
  buf[prefix.length] = 0x00
  buf.set(canonical, prefix.length + 1)
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf))
}

export type PrfSalts = { prfFirstSalt: Uint8Array; prfSecondSalt: Uint8Array }

/** Both salts every ceremony sends: the canonical salt in `first`, its contextualisation in `second`. */
export async function prfSalts(): Promise<PrfSalts> {
  return { prfFirstSalt: MSK_PRF_SALT, prfSecondSalt: await contextualize(MSK_PRF_SALT) }
}
