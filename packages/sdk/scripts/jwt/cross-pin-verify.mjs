/**
 * Off-chain probe of Mode 2: can bb25 verify a proof bb22 produced?
 *
 * Not a substitute for cell C — the contract's verifier is a RecursiveAggregation constraint
 * expanded inside a ClientIVC proof, not this standalone call. But a red here would make a green
 * cell C very surprising, and it costs one call.
 */
import { readFileSync, writeFileSync } from "fs"
import { join, resolve, dirname } from "path"
import { fileURLToPath, pathToFileURL } from "url"

const __dirname = dirname(fileURLToPath(import.meta.url))
const RECORDS = resolve(__dirname, "../../test/fixtures/toolchain/records")
const S = { verifierTarget: "noir-recursive" }
const V = "5.2.0"
const dir22 = join(RECORDS, "fixture-5.1.0")

process.env.CRS_PATH = `${process.env.HOME}/.bb-crs`
const { Barretenberg, UltraHonkBackend } = await import(
  pathToFileURL(`/Users/jack-sw/.aztec/versions/${V}/node_modules/@aztec/bb.js/dest/node/index.js`).href
)
const api = await Barretenberg.new({
  bbPath: `/Users/jack-sw/.aztec/versions/${V}/bin/aztec-bb`,
  crsPath: process.env.CRS_PATH,
})
const toBytes = (f) =>
  Buffer.concat(f.map((x) => Buffer.from(BigInt(x).toString(16).padStart(64, "0"), "hex")))
try {
  const acir22 = JSON.parse(readFileSync(join(dir22, "zkJWT.json"), "utf-8"))
  const { proof } = JSON.parse(readFileSync(join(dir22, "proof.json"), "utf-8"))
  const { proof: corrupted } = JSON.parse(readFileSync(join(dir22, "proof-corrupted.json"), "utf-8"))
  const { public_inputs } = JSON.parse(readFileSync(join(dir22, "public_inputs.json"), "utf-8"))
  const backend = new UltraHonkBackend(acir22.bytecode, api)

  const ok = await backend.verifyProof({ proof: toBytes(proof), publicInputs: public_inputs }, S).catch((e) => `error: ${e.message}`)
  const bad = await backend.verifyProof({ proof: toBytes(corrupted), publicInputs: public_inputs }, S).catch(() => false)

  const rec = {
    question: "does bb25 verify a bb22-produced proof over ACIR_22 (off-chain)?",
    verifier_pin: V,
    proof_pin: "5.1.0",
    bb25_verifies_bb22_proof: ok,
    bb25_rejects_corrupted_bb22_proof: !bad,
  }
  writeFileSync(join(RECORDS, "cross-pin-offchain-verify.json"), JSON.stringify(rec, null, 2))
  console.log(JSON.stringify(rec, null, 2))
} finally {
  await api.destroy().catch(() => {})
}
