/**
 * ObsidionTokenBridge — ABI shape parity tests (Phase B of oxide-interop refactor).
 *
 * Asserts the L2 bridge contract's compiled artifact exposes the oxide-aligned
 * surface from `docs/plans/oxide-interop-refactor.md` §3.2:
 *
 *   - constructor(portal_address: EthAddress)
 *   - claim(recipient: AztecAddress, amount: u128, shared_secret: Field, message_leaf_index: Field)
 *   - withdraw(from: AztecAddress, l1_recipient: EthAddress, amount: u128)
 *   - transfer(from: AztecAddress, to: AztecAddress, amount: u128)
 *   - balance_of_private(owner: AztecAddress) -> u128
 *   - consume_signer_registration(tee: EthAddress, pub_key_x: Field,
 *                                 pub_key_y: Field, message_leaf_index: Field)
 *
 * And forbids the legacy obsidion-only names:
 *   - claim_private
 *   - exit_to_l1_private
 *   - drip_to_private (cross-contract mint path; bridge holds balances now)
 *   - set_token (no separate token contract anymore)
 *   - get_token / get_config / get_admin (config struct removed)
 *
 * Storage layout (§3.2):
 *   - balances occupies slot 3
 *
 * This is a RED-first test: it must fail against the current (pre-Phase-B)
 * artifact and pass once main.nr is rewritten and codegen has regenerated.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACT_PATH = resolve(
  __dirname,
  "../../src/artifacts/target/token_bridge/obsidion_token_bridge-ObsidionTokenBridge.json",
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
  // Aztec macros prepend an implicit `inputs` struct to externally-callable functions.
  // Strip it so this test reads the user-facing parameter list.
  (fn.abi?.parameters ?? []).filter((p) => p.name !== "inputs")

const findFn = (a: ContractArtifact, name: string): ContractFunction | undefined =>
  a.functions.find((f) => f.name === name)

const findFnNames = (a: ContractArtifact): string[] => a.functions.map((f) => f.name)

const getBridgeStorage = (a: ContractArtifact): StorageSlotEntry[] => {
  const allContracts = a.outputs?.globals?.storage ?? []
  const bridge = allContracts.find((entry) => {
    const cn = entry.fields.find((f) => f.name === "contract_name")?.value?.value
    return cn === "ObsidionTokenBridge"
  })
  if (!bridge) throw new Error("ObsidionTokenBridge storage entry not found in artifact")
  return bridge.fields.find((f) => f.name === "fields")?.value?.fields ?? []
}

const slotOf = (entries: StorageSlotEntry[], fieldName: string): number => {
  const e = entries.find((x) => x.name === fieldName)
  if (!e) return -1
  const slotHex = e.value.fields.find((x) => x.name === "slot")?.value?.value
  return slotHex ? parseInt(slotHex, 16) : -1
}

describe("ObsidionTokenBridge artifact — oxide-aligned surface (Phase B)", () => {
  it("contract name is ObsidionTokenBridge", () => {
    const a = loadArtifact()
    expect(a.name).toBe("ObsidionTokenBridge")
  })

  describe("legacy obsidion-only function names are removed", () => {
    const legacy = [
      "claim_private",
      "exit_to_l1_private",
      "drip_to_private",
      "set_token",
      "get_token",
      "get_config",
      "get_admin",
    ]
    for (const name of legacy) {
      it(`does not expose ${name}`, () => {
        const a = loadArtifact()
        expect(findFnNames(a)).not.toContain(name)
      })
    }
  })

  describe("oxide-aligned functions exist with the right parameter shape", () => {
    it("constructor(portal_address: EthAddress)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "constructor")
      expect(fn, "constructor missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["portal_address"])
      expect(params[0].type.kind).toBe("struct")
      expect(params[0].type.path).toMatch(/EthAddress$/)
    })

    it("claim(recipient, amount, shared_secret, message_leaf_index)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "claim")
      expect(fn, "claim missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual([
        "recipient",
        "amount",
        "shared_secret",
        "message_leaf_index",
      ])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
      expect(params[1].type.kind).toBe("integer")
      expect(params[1].type.width).toBe(128)
      expect(params[2].type.kind).toBe("field")
      expect(params[3].type.kind).toBe("field")
    })

    it("withdraw(from, l1_recipient, amount)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "withdraw")
      expect(fn, "withdraw missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["from", "l1_recipient", "amount"])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
      expect(params[1].type.path).toMatch(/EthAddress$/)
      expect(params[2].type.kind).toBe("integer")
      expect(params[2].type.width).toBe(128)
    })

    it("transfer(from, to, amount)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "transfer")
      expect(fn, "transfer missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["from", "to", "amount"])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
      expect(params[1].type.path).toMatch(/AztecAddress$/)
      expect(params[2].type.kind).toBe("integer")
      expect(params[2].type.width).toBe(128)
    })

    it("balance_of_private(owner) is exposed as an unconstrained utility", () => {
      const a = loadArtifact()
      const fn = findFn(a, "balance_of_private")
      expect(fn, "balance_of_private missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["owner"])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
    })

    it("consume_signer_registration(tee, pub_key_x, pub_key_y, message_leaf_index)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "consume_signer_registration")
      expect(fn, "consume_signer_registration missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual([
        "tee",
        "pub_key_x",
        "pub_key_y",
        "message_leaf_index",
      ])
      expect(params[0].type.path).toMatch(/EthAddress$/)
      expect(params[1].type.kind).toBe("field")
      expect(params[2].type.kind).toBe("field")
      expect(params[3].type.kind).toBe("field")
    })
  })

  describe("storage layout matches oxide", () => {
    it("balances occupies slot 3", () => {
      const a = loadArtifact()
      const entries = getBridgeStorage(a)
      const slot = slotOf(entries, "balances")
      expect(slot, `balances slot, got ${slot}`).toBe(3)
    })

    it("portal_address exists in storage", () => {
      const a = loadArtifact()
      const entries = getBridgeStorage(a)
      const slot = slotOf(entries, "portal_address")
      expect(slot).toBeGreaterThan(0)
    })

    it("approved_signers exists in storage", () => {
      const a = loadArtifact()
      const entries = getBridgeStorage(a)
      const slot = slotOf(entries, "approved_signers")
      expect(slot).toBeGreaterThan(0)
    })

    it("legacy `config` and `token` storage slots are gone", () => {
      const a = loadArtifact()
      const entries = getBridgeStorage(a)
      const names = entries.map((e) => e.name)
      expect(names).not.toContain("config")
      expect(names).not.toContain("token")
    })
  })
})
