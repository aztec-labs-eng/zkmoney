import { beforeAll, describe, expect, it } from "vitest"
import { bundleNameProofFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
import { OuterCircuitInputs, OuterCircuitInputsHelper } from "../../src/identity"
import { ProofResult } from "@zkpassport/utils"

describe("OuterCircuitInputsHelper", () => {
  let baseSubproofs: ProofResult[]
  let disclosureProof: ProofResult

  beforeAll(async () => {
    // Load the name proof fixtures
    const { proof } = await bundleNameProofFromFixture()

    // Convert to ProofResult array
    baseSubproofs = [proof.proof_a, proof.proof_b, proof.proof_c] as ProofResult[]
    disclosureProof = proof.proof_d as ProofResult


    console.log("Loaded proofs:")
    console.log("- Proof A:", baseSubproofs[0]?.name)
    console.log("- Proof B:", baseSubproofs[1]?.name)
    console.log("- Proof C:", baseSubproofs[2]?.name)
    console.log("- Proof D:", disclosureProof?.name)
  })

  it("should load the name proof fixtures correctly", () => {
    expect(baseSubproofs).toBeDefined()
    expect(baseSubproofs.length).toBe(3)
    expect(disclosureProof).toBeDefined()

    // Verify proof types
    expect(baseSubproofs[0]?.name).toContain("sig_check_dsc_tbs_700_rsa_pkcs_2048_sha256")
    expect(baseSubproofs[1]?.name).toContain("sig_check_id_data_tbs_700_rsa_pkcs_2048_sha256")
    expect(baseSubproofs[2]?.name).toContain("data_check_integrity_sa_sha256_dg_sha256")
    expect(disclosureProof?.name).toContain("disclose_bytes")
  })

  it("should prepare outer circuit inputs for single disclosure proof", async () => {
    const result: OuterCircuitInputs = await OuterCircuitInputsHelper.prepareOuterCircuitInputs(
      baseSubproofs,
      disclosureProof,
    )

    expect(result).toBeDefined()
    expect(result).toBeDefined()


    // Verify the outer circuit inputs structure
    expect(result).toHaveProperty("csc_to_dsc_proof")
    expect(result).toHaveProperty("dsc_to_id_data_proof")
    expect(result).toHaveProperty("integrity_check_proof")
    expect(result).toHaveProperty("disclosure_proof")

    // Verify each proof has the required fields
    expect(result.csc_to_dsc_proof).toHaveProperty("proof")
    expect(result.csc_to_dsc_proof).toHaveProperty("vkey")
    expect(result.csc_to_dsc_proof).toHaveProperty("public_inputs")
    expect(result.csc_to_dsc_proof).toHaveProperty("key_hash")
    expect(result.csc_to_dsc_proof).toHaveProperty("tree_hash_path")
    expect(result.csc_to_dsc_proof).toHaveProperty("tree_index")

    console.log("result.disclosure_proof.public_inputs: ", result.disclosure_proof.public_inputs)
  }, 30000) // Increase timeout for network calls

})
