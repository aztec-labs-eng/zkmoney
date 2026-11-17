import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Hex } from "viem"
import {
  anchorTiers,
  boundGrantCandidateProbe,
  type AnchorTier,
  type L2AddressOn,
  type OxideIdentityDeps,
  type ResolvedMsk,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { AmbiguousPasskeyError, NoWalletForPasskeyError } from "@obsidion/passkey-web"
import { bootstrapKeyProvider } from "../registration/registrationDeps"

/** A sign-in's outside anchors, with a presented bound grant before the claim ledger. */
export function enterTiers(
  config: WebWalletConfig,
  generations: OxideIdentityDeps,
  grant?: { nameHash: Hex; token: string },
  addressesFor?: (msk: Fr, l2Address: string) => L2AddressOn,
): AnchorTier[] {
  const tiers = anchorTiers(config, generations, addressesFor)
  if (grant && !config.accountServiceTestMode)
    tiers.splice(1, 0, {
      name: "name-grant",
      probes: [boundGrantCandidateProbe(config, grant.nameHash, grant.token)],
    })
  return tiers
}

/** The resolver's non-answers as the errors the screens show. */
export function requireResolved(result: ResolvedMsk): Extract<ResolvedMsk, { kind: "resolved" }> {
  if (result.kind === "unknown") throw new NoWalletForPasskeyError()
  if (result.kind === "ambiguous") throw new AmbiguousPasskeyError()
  return result
}
