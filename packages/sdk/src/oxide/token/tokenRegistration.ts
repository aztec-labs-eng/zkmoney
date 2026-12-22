import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"

export type OxideTokenImmutablesSource = (token: AztecAddress) => Promise<OxideTokenImmutables>

export { readOxideTokenImmutables } from "@oxide/oxide-client/token_registration.js"
export type { OxideTokenImmutables }
export type { PortalDomain } from "@oxide/oxide-lib/types.js"
