/** Where every sandbox test wallet reads a token's immutables: whatever the harness shared for it. */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import type { OxideTokenImmutablesSource } from "../../../src/oxide/token/tokenRegistration.js"

const shared = new Map<string, () => Promise<OxideTokenImmutables>>()

/** Every sandbox test wallet reads `token`'s immutables with `read`. */
export function shareTokenImmutables(
  token: AztecAddress,
  read: () => Promise<OxideTokenImmutables>,
): void {
  shared.set(token.toString(), read)
}

/** The immutables of a token the harness shared. Throws for any other token. */
export const sandboxTokenImmutables: OxideTokenImmutablesSource = async (token) => {
  const read = shared.get(token.toString())
  if (!read) throw new Error(`The sandbox harness shared no token ${token}`)
  return read()
}
