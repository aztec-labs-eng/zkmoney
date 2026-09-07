import type { Hex } from "viem"
import {
  createOxideL1Reader,
  deriveBootstrapKey,
  registryCandidateProbe,
  resolveOxideAccountFactory,
  type AnchorTier,
  type CandidateProbe,
  type ResolvedMsk,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { AmbiguousPasskeyError, NoWalletForPasskeyError } from "@obsidion/passkey-web"
import { verifyAdmission } from "../identity/admission"

/**
 * The anchors a browser that has never held an account can ask. There is one, the L1 Registry
 * record: the account contract is private, so nothing on L2 can be looked up.
 */
export async function recoveryAnchorTiers(config: WebWalletConfig): Promise<AnchorTier[]> {
  const tuple = await getOxideTuple(config)
  const reader = createOxideL1Reader(l1PublicClient(config))
  return [
    {
      name: "registry",
      probes: [
        registryCandidateProbe({
          reader,
          accountFactory: resolveOxideAccountFactory({ tuple }),
          registry: requireTupleField(tuple, "registry") as Hex,
        }),
      ],
    },
  ]
}

/**
 * The campaign's own record of the signup, for a hand-off whose deposit has not registered the name
 * yet. It signed the user up under a bootstrap key from the same passkey, so it has seen exactly
 * one candidate. A campaign that cannot answer aborts the flow.
 */
export function campaignCandidateProbe(verify = verifyAdmission): CandidateProbe {
  return async (msk) => {
    const check = await verify(deriveBootstrapKey(msk))
    if (check.status === "unavailable") {
      throw new Error("The campaign could not confirm this passkey's signup")
    }
    return check.status === "unknown" ? "absent" : "anchored"
  }
}

/** The hand-off's anchors: the Registry, then the campaign's signup record wherever one is configured. */
export async function handoffAnchorTiers(config: WebWalletConfig): Promise<AnchorTier[]> {
  const tiers = await recoveryAnchorTiers(config)
  if (config.campaignUrl) tiers.push({ name: "campaign", probes: [campaignCandidateProbe()] })
  return tiers
}

/** The resolver's non-answers as the errors the screens show. */
export function requireResolved(result: ResolvedMsk): Extract<ResolvedMsk, { kind: "resolved" }> {
  if (result.kind === "unknown") throw new NoWalletForPasskeyError()
  if (result.kind === "ambiguous") throw new AmbiguousPasskeyError()
  return result
}
