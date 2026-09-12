/**
 * What the running chain has actually published, asked before anything is proved.
 *
 * An invoice escrow is never deployed: its address derives from the payment's own terms, and the
 * payer funds it only after checking the class it derived against the class the deployment
 * publishes. So a sandbox that has not published `PaylinkInvoice` — or has published a different
 * build of it — cannot take this payment at all, and a run that discovered that after two proofs
 * and an L1 deposit would have spent minutes to learn it.
 *
 * The PXE is the only thing here that answers the question, so this opens one, asks, and closes it.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { loadContractArtifact } from "@aztec/aztec.js/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { createNode } from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"

export interface ClassReport {
  /** The class this binary's artifact hashes to. */
  classId: string
  /** Whether the chain has publicly registered THAT class. */
  registered: boolean
  /** The class the served profile states, where it states one, and whether the chain has it. */
  stated?: { classId: string; registered: boolean; matches: boolean }
}

/**
 * Hold each artifact against the chain, and against what the profile states where it states
 * anything. `stated` is what turns "this build is newer than the sandbox" into a finding rather
 * than a mystery.
 */
export async function readPublishedClasses(args: {
  nodeUrl: string
  dataDirectory: string
  artifacts: Record<string, unknown>
  /** The served profile's own contract entries, to compare against. */
  stated: Record<string, { classId?: string } | undefined>
}): Promise<Record<string, ClassReport>> {
  const node = createNode(args.nodeUrl)
  const wallet = await ObsidionWalletBackend.create(node, { dataDirectory: args.dataDirectory })
  try {
    const registered = async (classId: string): Promise<boolean> =>
      Boolean(
        (
          await wallet
            .getContractClassMetadata(Fr.fromHexString(classId))
            .catch(() => ({ isContractClassPubliclyRegistered: false }))
        ).isContractClassPubliclyRegistered,
      )

    const out: Record<string, ClassReport> = {}
    for (const [name, artifact] of Object.entries(args.artifacts)) {
      // Callers import compiled artifact JSON straight from disk. `getContractClassFromArtifact`
      // wants a loaded `ContractArtifact`; handing it the raw JSON yields an id that matches
      // nothing, which reads as the chain having published a different build.
      const loaded = loadContractArtifact(artifact as never)
      const classId = (await getContractClassFromArtifact(loaded)).id.toString()
      const report: ClassReport = { classId, registered: await registered(classId) }
      const statedId = args.stated[name]?.classId
      if (statedId) {
        report.stated = {
          classId: statedId,
          registered: await registered(statedId),
          matches: statedId.toLowerCase() === classId.toLowerCase(),
        }
      }
      out[name] = report
    }
    return out
  } finally {
    await wallet.pxe.stop()
  }
}
