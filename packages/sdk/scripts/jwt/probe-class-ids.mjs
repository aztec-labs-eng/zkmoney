import { readFileSync, writeFileSync } from "fs"
import { createHash } from "crypto"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

const base = "test/fixtures/toolchain"
const out = {}
for (const pin of ["beta22", "beta25"]) {
  const p = `${base}/probe-${pin}/target/toolchain_probe-ToolchainProbe.json`
  const raw = readFileSync(p)
  const entry = { artifact_sha256: createHash("sha256").update(raw).digest("hex") }
  try {
    const json = JSON.parse(raw.toString("utf-8"))
    entry.noir_version = json.noir_version ?? null
    entry.aztec_version = json.aztec_version ?? null
    const artifact = loadContractArtifact(json)
    const cls = await getContractClassFromArtifact(artifact)
    entry.status = "ok"
    entry.class_id = cls.id.toString()
    entry.artifact_hash = cls.artifactHash.toString()
    entry.private_functions_root = cls.privateFunctionsRoot.toString()
  } catch (e) {
    entry.status = "unavailable"
    entry.error = String(e && e.message ? e.message : e)
  }
  out[pin] = entry
}
out.class_ids_match =
  out.beta22.status === "ok" && out.beta25.status === "ok"
    ? out.beta22.class_id === out.beta25.class_id
    : null
out.artifacts_identical = out.beta22.artifact_sha256 === out.beta25.artifact_sha256
out.computed_with = "5.2.0 stdlib"
writeFileSync(`${base}/records/probe-builds.json`, JSON.stringify(out, null, 2))
console.log(JSON.stringify(out, null, 2))
