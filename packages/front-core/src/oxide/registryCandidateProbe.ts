import type { Address } from "viem"
import type { CandidateProbe } from "../core/services/resolveRecoveredMsk"
import { deriveBootstrapKey } from "./oxideAccountKeys"
import type { OxideL1Reader } from "./oxideRegistration"

/**
 * The one chain anchor a web account has. Registration writes the Registry record for the
 * OxideAccount predicted from the master key's bootstrap key, and that record carries the L2
 * address the account was registered under. A candidate is the account when its predicted
 * OxideAccount has a name and the recorded L2 address is the one this candidate derives. A zero
 * name, no record, or a record for some other L2 address is `absent`. RPC failures propagate.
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
    // The name lives on the Registry, the L2 address on the metadata registry it points at.
    const metadata = await deps.reader.readAccountMetadataRegistry(deps.registry)
    const record = await deps.reader.readUserRecord(metadata, account)
    if (record === null) return "absent"
    return record.l2Address.toLowerCase() === l2Address.toLowerCase() ? "anchored" : "absent"
  }
}
