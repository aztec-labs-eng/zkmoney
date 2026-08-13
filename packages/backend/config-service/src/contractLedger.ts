import { readFileSync } from "fs"
import { ledgerContractSpec, profileContractSpec, type ProfileContractSpec } from "@obsidion/core/constants"
import type { ContractRelease } from "./releaseRecords.ts"

/**
 * The address ledger (`packages/backend/address-registry/deployed-contracts.json`) is the deploy's
 * own output, written per contract as each one lands. This reads one slot of it into release facts.
 *
 * What each contract must carry comes from its kind in `PROFILE_CONTRACTS`, never from which fields
 * happen to be present. Reading it the other way round is what let `assertedToken` — an oxide
 * contract with an empty row that no profile should carry — fail the whole reconcile, and what made
 * an L2 instance recorded without its class id look like a valid L1 entry.
 *
 * Everything is network-scoped because one network can be a code version ahead of another. The
 * artifact hash tolerates a legacy flat value — a pre-network-scoped record is still evidence for
 * drift detection — but the class id does not: lending another network's class id to this one would
 * tell a wallet to verify an instance against code this network never ran.
 */

type LedgerEntry = {
  address?: Record<string, string>
  artifactHash?: string
  artifactHashByNetwork?: Record<string, string>
  classIdByNetwork?: Record<string, string>
  configHash?: Record<string, string>
  policyManifest?: Record<string, unknown>
}

export type ContractFacts = Record<string, Omit<ContractRelease, "recordedAt">>

/** Empty strings are how the deploy seeds a row it has not filled in; they are not facts. */
function value(raw: string | undefined): string | undefined {
  return raw && raw.length > 0 ? raw : undefined
}

function readEntry(
  spec: ProfileContractSpec,
  entry: LedgerEntry | undefined,
  slotKey: string,
  network: string,
): Omit<ContractRelease, "recordedAt"> {
  const where = `${slotKey}.${spec.ledgerKey}`
  const address = value(entry?.address?.[network])
  const classId = value(entry?.classIdByNetwork?.[network])
  const artifactHash = value(entry?.artifactHashByNetwork?.[network]) ?? value(entry?.artifactHash)

  if (spec.kind === "l1-address") {
    if (!address) throw new Error(`contract ledger has no ${network} address for ${where}`)
    return { address }
  }

  if (spec.kind === "l2-class") {
    if (!classId) throw new Error(`contract ledger has no ${network} class id for ${where}`)
    // No address by construction: a class with no canonical instance has none to lend.
    return { classId, ...(artifactHash ? { artifactHash } : {}) }
  }

  // l2-instance: the address is only publishable alongside the class id its code hashes to.
  if (!address || !classId || !artifactHash) {
    const missing = [!address && "address", !classId && "classIdByNetwork", !artifactHash && "artifactHash"]
      .filter(Boolean)
      .join(", ")
    throw new Error(`contract ledger has no complete ${network} facts for ${where} (missing ${missing})`)
  }

  const meta: Record<string, unknown> = {}
  const configHash = value(entry?.configHash?.[network])
  if (configHash) meta.configHash = configHash
  const policyManifest = entry?.policyManifest?.[network]
  if (policyManifest !== undefined) meta.policyManifest = policyManifest

  return {
    address,
    classId,
    artifactHash,
    ...(Object.keys(meta).length > 0 ? { meta } : {}),
  }
}

/**
 * `selected` names profile contracts (what a plan names). Without it, every catalog contract the
 * slot actually holds a row for is read — a name the catalog does not know is skipped rather than
 * failing the read, since the ledger is also where oxide's own rows live.
 */
export function readContractLedger(
  ledgerPath: string,
  slotKey: string,
  network: string,
  selected?: string[],
): ContractFacts {
  const ledger = JSON.parse(readFileSync(ledgerPath, "utf8")) as Record<string, Record<string, unknown>>
  const slot = ledger[slotKey]
  if (!slot || typeof slot !== "object") throw new Error(`contract ledger has no version ${slotKey}`)

  const facts: ContractFacts = {}

  if (selected?.length) {
    for (const profileKey of selected) {
      const spec = profileContractSpec(profileKey)
      if (!spec) throw new Error(`${profileKey} is not a profile contract (see PROFILE_CONTRACTS)`)
      if (spec.standing) {
        throw new Error(`${profileKey} is a standing environment fact and is not read from the ledger`)
      }
      facts[profileKey] = readEntry(spec, slot[spec.ledgerKey!] as LedgerEntry, slotKey, network)
    }
    return facts
  }

  for (const ledgerKey of Object.keys(slot)) {
    if (ledgerKey === "l1Addresses") continue
    const spec = ledgerContractSpec(ledgerKey)
    // Not ours to publish: oxide's token, or a row a later slot added that no profile carries.
    if (!spec || spec.standing) continue
    facts[spec.profileKey] = readEntry(spec, slot[ledgerKey] as LedgerEntry, slotKey, network)
  }
  return facts
}
