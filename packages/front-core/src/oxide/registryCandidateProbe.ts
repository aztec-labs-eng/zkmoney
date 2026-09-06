import type { Address } from "viem"
import type { CandidateProbe } from "../core/services/resolveRecoveredMsk"
import { deriveBootstrapKey } from "./oxideAccountKeys"
import type { OxideL1Reader } from "./oxideRegistration"

/**
 * The one chain anchor a web account has. Registration names the OxideAccount predicted from the
 * master key's bootstrap key in the NameRegistry, and the AccountMetadataRegistry it points at
 * records the L2 address the account was registered under. A candidate is the account when its
 * predicted OxideAccount holds a name and the recorded L2 address is the one this candidate
 * derives. No name is `absent`; so is a missing record, or one for some other L2 address. RPC
 * failures propagate.
 */
export function registryCandidateProbe(deps: {
  reader: Pick<
    OxideL1Reader,
    "predictAccountAddress" | "readNameOf" | "readAccountMetadataRegistry" | "readUserRecord"
  >
  accountFactory: Address
  registry: Address
}): CandidateProbe {
  return async (msk, l2Address) => {
    const bootstrap = deriveBootstrapKey(msk).address
    const account = await deps.reader.predictAccountAddress(deps.accountFactory, bootstrap)
    const nameHash = await deps.reader.readNameOf(deps.registry, account)
    if (/^0x0*$/.test(nameHash)) return "absent"
    const metadata = await deps.reader.readAccountMetadataRegistry(deps.registry)
    const record = await deps.reader.readUserRecord(metadata, account)
    if (!record) return "absent"
    return record.l2Address.toLowerCase() === l2Address.toLowerCase() ? "anchored" : "absent"
  }
}
