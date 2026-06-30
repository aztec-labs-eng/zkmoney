/**
 * AssertedTokenContract — ABI shape parity tests.
 *
 * Asserts the vendored L2 bridge artifact exposes the oxide surface:
 *
 *   - constructor(portal_address: EthAddress, name: str<31>, symbol: str<31>,
 *                 decimals: u8, minter: AztecAddress, admin: AztecAddress)
 *   - store_unclaimed_deposit(...) — lazy-claim records an L1->L2 deposit (the explicit `claim` was removed)
 *   - withdraw(from: AztecAddress, l1_recipient: EthAddress, amount: u128)
 *   - transfer_private_to_private(from: AztecAddress, to: AztecAddress, amount: u128, _nonce: Field)
 *   - balance_of_private(owner: AztecAddress) -> u128
 *   - consume_signer_registration(pub_key_x_hi: Field, pub_key_x_lo: Field,
 *                                 pub_key_y_hi: Field, pub_key_y_lo: Field,
 *                                 message_leaf_index: Field)
 *
 * And forbids the legacy obsidion-only names:
 *   - claim_private
 *   - exit_to_l1_private
 *   - drip_to_private (cross-contract mint path; bridge holds balances now)
 *   - set_token (no separate token contract anymore)
 *   - get_token / get_config / get_admin (config struct removed)
 *   - transfer (renamed to transfer_private_to_private to match oxide)
 *
 * Storage layout:
 *   - balances occupies slot 3
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import { describe, expect, it } from "vitest"

const __dirname = dirname(fileURLToPath(import.meta.url))
const ARTIFACT_PATH = resolve(
  __dirname,
  "../../src/artifacts/target/asserted_token_contract/asserted_token_contract-AssertedToken.json",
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
    return cn === "AssertedToken"
  })
  if (!bridge) throw new Error("AssertedToken storage entry not found in artifact")
  return bridge.fields.find((f) => f.name === "fields")?.value?.fields ?? []
}

const slotOf = (entries: StorageSlotEntry[], fieldName: string): number => {
  const e = entries.find((x) => x.name === fieldName)
  if (!e) return -1
  const slotHex = e.value.fields.find((x) => x.name === "slot")?.value?.value
  return slotHex ? parseInt(slotHex, 16) : -1
}

describe("AssertedToken artifact — oxide surface", () => {
  it("contract name is AssertedToken", () => {
    const a = loadArtifact()
    expect(a.name).toBe("AssertedToken")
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
      "transfer",
    ]
    for (const name of legacy) {
      it(`does not expose ${name}`, () => {
        const a = loadArtifact()
        expect(findFnNames(a)).not.toContain(name)
      })
    }
  })

  describe("oxide-aligned functions exist with the right parameter shape", () => {
    it("constructor(portal_address, name, symbol, decimals)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "constructor")
      expect(fn, "constructor missing").toBeDefined()
      const params = userVisibleParams(fn!)
      // oxide 4.3.0 stable (commit ade5dbd "Update to 4.3.0 stable") dropped
      // the legacy `minter` and `admin` constructor args; role management
      // moved to separate post-deploy admin operations.
      expect(params.map((p) => p.name)).toEqual([
        "portal_address",
        "name",
        "symbol",
        "decimals",
      ])
      expect(params[0].type.kind).toBe("struct")
      expect(params[0].type.path).toMatch(/EthAddress$/)
      expect(params[3].type.kind).toBe("integer")
      expect(params[3].type.width).toBe(8)
    })

    it("lazy-claim: explicit claim removed, store_unclaimed_deposit present", () => {
      const a = loadArtifact()
      // oxide's lazy-claim refactor removed the explicit `claim(...)` entrypoint —
      // an L1->L2 deposit is absorbed when the recipient next transacts, recorded
      // via `store_unclaimed_deposit` and surfaced through `next_claimable_deposits`
      // (`balance_of_private` sums unclaimed deposits).
      expect(findFn(a, "claim"), "explicit claim should be removed").toBeUndefined()
      expect(
        findFn(a, "store_unclaimed_deposit"),
        "store_unclaimed_deposit missing",
      ).toBeDefined()
    })

    it("withdraw(from, l1_recipient, amount, processor_tip, prover_tip)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "withdraw")
      expect(fn, "withdraw missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual([
        "from",
        "l1_recipient",
        "amount",
        "processor_tip",
        "prover_tip",
      ])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
      expect(params[1].type.path).toMatch(/EthAddress$/)
      expect(params[2].type.kind).toBe("integer")
      expect(params[2].type.width).toBe(128)
      expect(params[3].type.kind).toBe("integer")
      expect(params[3].type.width).toBe(128)
      expect(params[4].type.kind).toBe("integer")
      expect(params[4].type.width).toBe(128)
    })

    it("transfer_private_to_private(from, to, amount, _nonce)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "transfer_private_to_private")
      expect(fn, "transfer_private_to_private missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["from", "to", "amount", "_nonce"])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
      expect(params[1].type.path).toMatch(/AztecAddress$/)
      expect(params[2].type.kind).toBe("integer")
      expect(params[2].type.width).toBe(128)
      expect(params[3].type.kind).toBe("field")
    })

    it("balance_of_private(owner) is exposed as an unconstrained utility", () => {
      const a = loadArtifact()
      const fn = findFn(a, "balance_of_private")
      expect(fn, "balance_of_private missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual(["owner"])
      expect(params[0].type.path).toMatch(/AztecAddress$/)
    })

    it("consume_signer_registration(pub_key_x_hi, pub_key_x_lo, pub_key_y_hi, pub_key_y_lo, message_leaf_index)", () => {
      const a = loadArtifact()
      const fn = findFn(a, "consume_signer_registration")
      expect(fn, "consume_signer_registration missing").toBeDefined()
      const params = userVisibleParams(fn!)
      expect(params.map((p) => p.name)).toEqual([
        "pub_key_x_hi",
        "pub_key_x_lo",
        "pub_key_y_hi",
        "pub_key_y_lo",
        "message_leaf_index",
      ])
      // All 5 args are bare fields (the contract recombines the halves
      // and recomputes the eth address from the secp pubkey on-chain).
      expect(params[0].type.kind).toBe("field")
      expect(params[1].type.kind).toBe("field")
      expect(params[2].type.kind).toBe("field")
      expect(params[3].type.kind).toBe("field")
      expect(params[4].type.kind).toBe("field")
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
