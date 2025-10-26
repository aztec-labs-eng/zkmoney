import { createLogger, type Logger } from "@aztec/foundation/log"
import type { CircuitSimulator } from "@aztec/simulator/client"
import type { PrivateExecutionStep } from "@aztec/stdlib/kernel"
import { ClientIvcProof } from "@aztec/stdlib/proofs"
import { serializeWitness } from "@aztec/noir-noirc_abi"
import { Encoder } from "msgpackr/pack"
import { ungzip } from "pako"

import { BBPrivateKernelProver } from "../bb_private_kernel_prover.js"
import { BundleArtifactProvider } from "@aztec/noir-protocol-circuits-types/client/bundle"

// Import from bb-rn.js. We import direct source path to avoid ESM resolution pitfalls in workspace builds.
import { BarretenbergApiNative } from "bb-rn.js"

type RNExecutionStep = {
  functionName: string
  bytecode: Uint8Array
  witness: Uint8Array
  vk: Uint8Array
}

async function toRNExecutionStep(step: PrivateExecutionStep): Promise<RNExecutionStep> {
  return {
    functionName: step.functionName,
    bytecode: ungzip(step.bytecode),
    witness: ungzip(await serializeWitness(step.witness)),
    vk: step.vk,
  }
}

function packSteps(steps: RNExecutionStep[]): Uint8Array {
  return new Encoder({ useRecords: false }).pack(steps)
}

function parseBigEndianU32Array(buffer: Uint8Array): number[] {
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  const count = buffer.byteLength >>> 2
  const out = new Array<number>(count)
  for (let i = 0, off = 0; i < count; i++, off += 4) out[i] = dv.getUint32(off, false)
  return out
}

export class BBRNPrivateKernelProver extends BBPrivateKernelProver {
  private api = new BarretenbergApiNative()

  constructor(simulator: CircuitSimulator, log: Logger = createLogger("bb-prover:rn")) {
    super(new BundleArtifactProvider(), simulator, log)
  }

  public override async createClientIvcProof(
    executionSteps: PrivateExecutionStep[],
  ): Promise<ClientIvcProof> {
    const steps = await Promise.all(executionSteps.map(toRNExecutionStep))
    const ivcInputs = packSteps(steps)
    const [proof] = await this.api.acirProveAztecClient(ivcInputs)
    return new ClientIvcProof(Buffer.from(proof))
  }

  public override async computeGateCountForCircuit(bytecode: Buffer): Promise<number> {
    const step: RNExecutionStep = {
      functionName: "gates",
      bytecode: ungzip(bytecode),
      witness: new Uint8Array(),
      vk: new Uint8Array(),
    }
    const countsBuf = await this.api.acirGatesAztecClient(packSteps([step]))
    const counts = parseBigEndianU32Array(countsBuf)
    return counts[0] ?? 0
  }
}
