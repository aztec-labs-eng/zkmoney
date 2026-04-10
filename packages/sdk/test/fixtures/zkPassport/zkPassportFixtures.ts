import * as fs from "fs"
import * as path from "path"

export async function bundleProofsFromFixture() {
  const fixtureDir = path.resolve(__dirname)
  const proofPaths = {
    proof_a: path.join(fixtureDir, "1_sig_check_dsc_tbs_700_rsa_pkcs_2048_sha256_proof.json"),
    proof_b: path.join(fixtureDir, "2_sig_check_id_data_tbs_700_rsa_pkcs_2048_sha256_proof.json"),
    proof_c: path.join(fixtureDir, "3_data_check_integrity_sha256_proof.json"),
    proof_d: path.join(fixtureDir, "4_disclose_bytes_proof.json"),
  }

  // Read and parse each proof file
  const proofData = {
    proof_a: JSON.parse(fs.readFileSync(proofPaths.proof_a, "utf8")),
    proof_b: JSON.parse(fs.readFileSync(proofPaths.proof_b, "utf8")),
    proof_c: JSON.parse(fs.readFileSync(proofPaths.proof_c, "utf8")),
    proof_d: JSON.parse(fs.readFileSync(proofPaths.proof_d, "utf8")),
  }

  return { proof: proofData }
}

export async function bundleNameProofFromFixture() {
  const fixtureDir = path.resolve(__dirname, "name")
  const proofPaths = {
    proof_a: path.join(fixtureDir, "1_sig_check_dsc_tbs_700_rsa_pkcs_2048_sha256.json"),
    proof_b: path.join(fixtureDir, "2_sig_check_id_data_tbs_700_rsa_pkcs_2048_sha256_proof.json"),
    proof_c: path.join(fixtureDir, "3_data_check_integrity_sha256_proof.json"),
    proof_d: path.join(fixtureDir, "4_disclose_bytes_proof.json"),
  }

  // Read and parse each proof file
  const proofData = {
    proof_a: JSON.parse(fs.readFileSync(proofPaths.proof_a, "utf8")),
    proof_b: JSON.parse(fs.readFileSync(proofPaths.proof_b, "utf8")),
    proof_c: JSON.parse(fs.readFileSync(proofPaths.proof_c, "utf8")),
    proof_d: JSON.parse(fs.readFileSync(proofPaths.proof_d, "utf8")),
  }

  return { proof: proofData }
}

export async function getCompressedProofFromFixture() {
  const fixtureDir = path.resolve(__dirname)
  const proofPath = path.join(fixtureDir, "compressed_fixture.json")
  const proof = JSON.parse(fs.readFileSync(proofPath, "utf8"))
  return proof
}
