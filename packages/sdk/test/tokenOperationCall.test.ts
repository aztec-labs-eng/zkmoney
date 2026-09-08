/**
 * Caller-side ABI guard for `buildTokenOperationCall`. `Contract.methods` is index-signature
 * typed, so a wrong argument count or order compiles and only throws when a tx is built. This
 * asserts the arguments the builder passes against the parameter list the artifact declares.
 */
import { describe, expect, it } from "vitest"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { Contract } from "@aztec/aztec.js/contracts"

import { buildTokenOperationCall } from "../src/services/tokenOperationCall.js"
import type { Operation } from "../src/oxide/index.js"

async function oxideTokenArtifact(): Promise<ContractArtifact> {
  const json = await import(
    "../../contracts/src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(json.default as NoirCompiledContract)
}

function recordingContract(artifact: ContractArtifact) {
  const calls: Array<{ name: string; args: unknown[] }> = []
  const methods = Object.fromEntries(
    artifact.functions.map((fn) => [
      fn.name,
      (...args: unknown[]) => {
        calls.push({ name: fn.name, args })
        return { with: () => undefined }
      },
    ]),
  )
  return { contract: { artifact, methods } as unknown as Contract, calls }
}

function parameterNames(artifact: ContractArtifact, name: string): string[] {
  const fn = artifact.functions.find((f) => f.name === name)
  expect(fn, `${name} missing from artifact`).toBeDefined()
  return fn!.parameters.map((p) => p.name)
}

describe("buildTokenOperationCall", () => {
  it("passes withdraw's arguments in the artifact's order", async () => {
    const artifact = await oxideTokenArtifact()
    const { contract, calls } = recordingContract(artifact)
    const op: Operation = {
      kind: "withdraw",
      from: AztecAddress.fromNumberUnsafe(1),
      l1Recipient: EthAddress.fromNumber(2),
      amount: 100n,
      processorTip: 1n,
      proverTip: 0n,
    }

    buildTokenOperationCall(contract, op, [])

    const names = parameterNames(artifact, "withdraw")
    expect(calls[0]!.args).toHaveLength(names.length)
    expect(names.indexOf("meta")).toBe(names.length - 2)
    expect(calls[0]!.args[names.indexOf("meta")]).toHaveLength(7)
  })

  it("passes transfer's arguments in the artifact's order", async () => {
    const artifact = await oxideTokenArtifact()
    const { contract, calls } = recordingContract(artifact)
    const op: Operation = {
      kind: "transfer",
      from: AztecAddress.fromNumberUnsafe(1),
      to: AztecAddress.fromNumberUnsafe(2),
      amount: 100n,
    }

    buildTokenOperationCall(contract, op, [])

    const names = parameterNames(artifact, "transfer")
    expect(calls[0]!.args).toHaveLength(names.length)
    expect(calls[0]!.args[names.indexOf("meta")]).toHaveLength(7)
  })

  it("keeps a caller-supplied meta", async () => {
    const artifact = await oxideTokenArtifact()
    const { contract, calls } = recordingContract(artifact)
    const meta = Array(7).fill(9)
    const op: Operation = {
      kind: "withdraw",
      from: AztecAddress.fromNumberUnsafe(1),
      l1Recipient: EthAddress.fromNumber(2),
      amount: 100n,
      processorTip: 0n,
      proverTip: 0n,
      meta,
    }

    buildTokenOperationCall(contract, op, [])

    const names = parameterNames(artifact, "withdraw")
    expect(calls[0]!.args[names.indexOf("meta")]).toBe(meta)
  })
})
