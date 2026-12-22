import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACT_PATH = resolve(
  __dirname,
  "../../src/artifacts/target/oxide_token_contract/oxide_token_contract-OxideToken.json",
)

interface AbiParam {
  name: string
  type: { kind: string; path?: string; sign?: string; width?: number }
}

interface ContractFunction {
  name: string
  abi?: { parameters: AbiParam[] }
}

interface StorageSlotEntry {
  name: string
  value: { fields: { name: string; value: { value: string } }[] }
}

interface StorageContractEntry {
  fields: {
    name: string
    value: { value?: string; fields?: StorageSlotEntry[] }
  }[]
}

interface ContractArtifact {
  name: string
  functions: ContractFunction[]
  outputs?: {
    globals?: {
      storage?: StorageContractEntry[]
    }
  }
}

const loadArtifact = (): ContractArtifact =>
  JSON.parse(readFileSync(ARTIFACT_PATH, "utf-8")) as ContractArtifact

const userVisibleParams = (fn: ContractFunction): AbiParam[] =>
  (fn.abi?.parameters ?? []).filter((p) => p.name !== "inputs")

const findFn = (a: ContractArtifact, name: string): ContractFunction | undefined =>
  a.functions.find((f) => f.name === name)

const getBridgeStorage = (a: ContractArtifact): StorageSlotEntry[] => {
  const allContracts = a.outputs?.globals?.storage ?? []
  const bridge = allContracts.find((entry) => {
    const cn = entry.value?.fields?.find((f) => f.name === "contract_name")?.value?.value
    return cn === "OxideToken"
  })
  if (!bridge) throw new Error("OxideToken storage entry not found in artifact")
  return bridge.value?.fields?.find((f) => f.name === "fields")?.value?.fields ?? []
}

const slotOf = (entries: StorageSlotEntry[], fieldName: string): number => {
  const e = entries.find((x) => x.name === fieldName)
  if (!e) return -1
  const slotHex = e.value.fields.find((x) => x.name === "slot")?.value?.value
  return slotHex ? parseInt(slotHex, 16) : -1
}

describe("OxideToken artifact — oxide surface", () => {
  it("contract name is OxideToken", () => {
    const a = loadArtifact()
    expect(a.name).toBe("OxideToken")
  })

  describe("oxide-aligned functions exist with the right parameter shape", () => {
    it("has no constructor and stores its immutables", () => {
      const a = loadArtifact()
      expect(findFn(a, "constructor")).toBeUndefined()
      const fn = findFn(a, "store_immutables")
      expect(fn, "store_immutables missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["immutables"])
      expect(params[0].type.path).toMatch(/OxideTokenImmutables$/)
    })

    it("lazy deposit spending: store_deposit present", () => {
      const a = loadArtifact()
      expect(findFn(a, "store_deposit"), "store_deposit missing").toBeDefined()
    })

    it("withdraw(from, executor, user_payload_hash, amount, prover_tip, authwit_nonce)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "withdraw")
      expect(fn, "withdraw missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual([
        "from",
        "executor",
        "user_payload_hash",
        "amount",
        "prover_tip",
        "authwit_nonce",
      ])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
      expect(params[1].type.path).toMatch(/EthAddress$/)
      expect(params[2].type.kind).toBe("field")
      expect(params[3].type.kind).toBe("integer")
      expect(params[3].type.width).toBe(128)
      expect(params[4].type.kind).toBe("integer")
      expect(params[4].type.width).toBe(128)
      expect(params[5].type.kind).toBe("field")
    })

    it("transfer(from, to, amount, meta, authwit_nonce)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "transfer")
      expect(fn, "transfer missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["from", "to", "amount", "meta", "authwit_nonce"])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
      expect(params[1].type.path).toMatch(/AztecAddress$/)
      expect(params[2].type.kind).toBe("integer")
      expect(params[2].type.width).toBe(128)
      expect(params[3].type.kind).toBe("array")
      expect(params[3].type.length).toBe(TRANSFER_META_LEN)
      expect(params[4].type.kind).toBe("field")
    })

    it("balance_of(owner) is exposed as an unconstrained utility", () => {
      const a = loadArtifact()
      const fn = findFn(a, "balance_of")
      expect(fn, "balance_of missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["owner"])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
    })
  })

  describe("storage layout matches oxide", () => {
    it("balances is the only storage field", () => {
      const a = loadArtifact()
      const entries = getBridgeStorage(a)
      expect(entries.map((e) => e.name)).toEqual(["balances"])
      expect(slotOf(entries, "balances")).toBe(1)
    })
  })
})
