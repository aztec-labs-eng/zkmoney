// The committed trust anchor: the root the API accepts proofs against, in the one form the build
// names the artifact by and the client asks for it by. The front end and the API deploy
// separately, so the client derives its download path from THIS root, never from the API's answer:
// a build can only ask for the file it shipped, and a disagreement between the two roots is
// reported as skew instead of a 404 on a path nothing wrote.

import { toHex } from "viem"
import committed from "./data/eligible-addresses-tree.json"
import type { EligibleAddressTreeMeta } from "./tree"

export const ELIGIBILITY_TREE_META = committed as EligibleAddressTreeMeta

/** 32-byte hex, the form GET /api/eligibility/root answers with. */
export const ELIGIBILITY_ROOT_HEX = toHex(BigInt(ELIGIBILITY_TREE_META.root), { size: 32 })
