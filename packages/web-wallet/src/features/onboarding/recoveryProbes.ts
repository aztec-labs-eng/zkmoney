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
import { AmbiguousPasskeyError, NoWalletForPasskeyError } from "../../platform/auth/passkeyErrors"
import { verifyAdmission } from "../identity/admission"

/**
 * The anchors a browser that has never held an account can ask. There is one: the L1 Registry
 * record registration wrote. The account contract is private, so nothing on L2 can be looked up,
 * and a nameless account has no record here at all.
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
 * The campaign's own record of the signup, for a hand-off whose deposit has not registered the
 * name yet. The campaign signed the user up under the bootstrap key it derived from the same
 * passkey, so it has seen exactly one candidate: granted or queued is `anchored`, never-seen is
 * `absent`, and a campaign that cannot answer aborts the flow.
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

/**
 * The hand-off's anchors: the Registry, then the campaign's signup record wherever a campaign is
 * configured, whether or not its admission gate is armed.
 */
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
