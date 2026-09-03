import type { Address } from "viem"
import type { CandidateProbe } from "../core/services/resolveRecoveredMsk"
import { deriveBootstrapKey } from "./oxideAccountKeys"
import type { OxideL1Reader } from "./oxideRegistration"

/**
 * The one chain anchor a web account has. Registration writes the Registry record for the
 * OxideAccount predicted from the master key's bootstrap key, and that record carries the L2
 * address the account was registered under. A candidate is the account when its predicted
 * OxideAccount has a name and the recorded L2 address is the one this candidate derives. A zero
 * record is `absent`; so is a record for some other L2 address. RPC failures propagate.
 */
export function registryCandidateProbe(deps: {
  reader: Pick<OxideL1Reader, "predictAccountAddress" | "getUser">
  accountFactory: Address
  registry: Address
}): CandidateProbe {
  return async (msk, l2Address) => {
    const bootstrap = deriveBootstrapKey(msk).address
    const account = await deps.reader.predictAccountAddress(deps.accountFactory, bootstrap)
    const user = await deps.reader.getUser(deps.registry, account)
    if (/^0x0*$/.test(user.nameHash)) return "absent"
    return user.l2Address.toLowerCase() === l2Address.toLowerCase() ? "anchored" : "absent"
  }
}
