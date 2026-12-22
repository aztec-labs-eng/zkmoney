import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ClaimSponsorContext } from "./claimSponsor.js"

export function sponsoredAccounts(
  sponsor: ClaimSponsorContext,
  acting: AztecAddress,
): {
  args: { user: AztecAddress; intentsAccount?: AztecAddress }
  scopes: AztecAddress[]
} {
  const payer = sponsor.payer ?? acting
  if (payer.equals(acting)) return { args: { user: acting }, scopes: [acting] }
  return { args: { user: payer, intentsAccount: acting }, scopes: [payer, acting] }
}
