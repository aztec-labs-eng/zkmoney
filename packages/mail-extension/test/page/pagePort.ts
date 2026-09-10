/**
 * The page leaf over the Node build of bb.js and NoirJS: execute, prove, verify.
 *
 * Loads `page_figures`'s compiled artifact by path. Registering it in `circuitSource.ts` beside the
 * tree's leaves is the artifact lane's; until then the path is the one `nargo compile` writes.
 */

import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Barretenberg, deflattenFields, UltraHonkBackend } from "@aztec/bb.js"
import { Noir } from "@aztec/noir-noir_js"

import { assertPageArtifactAgrees } from "../../src/prove/page/constants"
import {
  claimFromPublicInputs,
  flattenReturn,
  type InputMap,
  type PageLeafClaim,
} from "../../src/prove/page/witness"
import { LEAF_TARGET } from "../../src/prove/tree/constants"

export const PAGE_CIRCUIT =
  process.env.PAGE_FIGURES_JSON ??
  fileURLToPath(
    new URL(
      "../../../contracts/circuits/pdfText/page_figures/target/pdf_text_page_figures.json",
      import.meta.url,
    ),
  )

export interface PageArtifact {
  bytecode: string
  abi: { return_type: { abi_type: unknown } }
  noir_version: string
}

export function readPageArtifact(): PageArtifact | null {
  if (!existsSync(PAGE_CIRCUIT)) return null
  const artifact = JSON.parse(readFileSync(PAGE_CIRCUIT, "utf8")) as PageArtifact
  assertPageArtifactAgrees(artifact.abi)
  return artifact
}

export interface ProvedPageLeaf {
  claim: PageLeafClaim
  publicInputs: string[]
  proofFields: string[]
  executeMs: number
  proveMs: number
  verifyMs: number
  verified: boolean
}

export interface PagePort {
  /** The solver alone: what the leaf claims, in seconds rather than minutes. */
  execute(inputs: InputMap): Promise<{ claim: PageLeafClaim; ms: number }>
  prove(inputs: InputMap): Promise<ProvedPageLeaf>
  dispose(): Promise<void>
}

export async function createPagePort(
  artifact: PageArtifact,
  log: (m: string) => void = () => {},
): Promise<PagePort> {
  const api = await Barretenberg.new({})
  const noir = new Noir(artifact as never)
  const backend = new UltraHonkBackend(artifact.bytecode, api)
  const returnType = artifact.abi.return_type.abi_type

  return {
    async execute(inputs) {
      const started = Date.now()
      const { returnValue } = await noir.execute(inputs as never)
      const claim = claimFromPublicInputs(flattenReturn(returnType, returnValue))
      return { claim, ms: Date.now() - started }
    },
    async prove(inputs) {
      const executeStart = Date.now()
      const { witness } = await noir.execute(inputs as never)
      const executeMs = Date.now() - executeStart
      const proveStart = Date.now()
      const proof = await backend.generateProof(witness, { verifierTarget: LEAF_TARGET })
      const proveMs = Date.now() - proveStart
      const verifyStart = Date.now()
      const verified = await backend.verifyProof(proof, { verifierTarget: LEAF_TARGET })
      const verifyMs = Date.now() - verifyStart
      const proofFields = deflattenFields(proof.proof)
      log(`page leaf: execute ${executeMs}ms prove ${proveMs}ms verify ${verifyMs}ms`)
      return {
        claim: claimFromPublicInputs(proof.publicInputs),
        publicInputs: proof.publicInputs,
        proofFields,
        executeMs,
        proveMs,
        verifyMs,
        verified,
      }
    },
    async dispose() {
      await api.destroy()
    },
  }
}
