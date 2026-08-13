import { readFileSync } from "fs"
import type { ContractRelease } from "./releaseRecords.ts"

/**
 * The address ledger (`packages/backend/address-registry/deployed-contracts.json`) is the deploy's
 * own output, written per contract as each one lands. This reads one slot of it into release facts.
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
}

export type ContractFacts = Record<string, Omit<ContractRelease, "recordedAt">>

export function readContractLedger(
  ledgerPath: string,
  version: string,
  network: string,
  selected?: string[],
): ContractFacts {
  const ledger = JSON.parse(readFileSync(ledgerPath, "utf8")) as Record<string, Record<string, unknown>>
  const slot = ledger[version]
  if (!slot || typeof slot !== "object") throw new Error(`contract ledger has no version ${version}`)

  const names = selected?.length
    ? selected
    : Object.keys(slot).filter((name) => name !== "l1Addresses")

  const facts: ContractFacts = {}
  for (const name of names) {
    const entry = slot[name] as LedgerEntry | undefined
    const address = entry?.address?.[network]
    const artifactHash = entry?.artifactHashByNetwork?.[network] ?? entry?.artifactHash
    if (!address || !artifactHash) {
      throw new Error(`contract ledger has no complete ${network} facts for ${version}.${name}`)
    }
    const classId = entry?.classIdByNetwork?.[network]
    facts[name] = { address, artifactHash, ...(classId ? { classId } : {}) }
  }

  // L1 addresses have no class to verify and no artifact of ours behind them.
  const l1 = (slot.l1Addresses as Record<string, Record<string, string>> | undefined)?.[network] ?? {}
  for (const [name, address] of Object.entries(l1)) {
    if (typeof address === "string" && /^0x[0-9a-fA-F]{40}$/.test(address)) facts[name] = { address }
  }
  return facts
}
