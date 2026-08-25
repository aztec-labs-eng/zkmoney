#!/usr/bin/env node
/**
 * Build a zkJWT proof at an explicitly pinned aztec toolchain, offline.
 *
 * Four things decide which "pin" a proof belongs to, and missing any one yields a hybrid:
 * the Noir compiler, the bb native binary, the bb.js CLIENT, and the CRS. The repo's
 * generate-zkjwt-proof.mjs statically imports the repo-pinned bb.js, so it can only ever
 * produce proofs at the repo's pin — hence this variant, which resolves bb.js dynamically
 * from the chosen version directory and asserts the version it got.
 *
 * Consumes a Prover.toml the caller has already written; never constructs the JWT itself.
 *
 * Usage:
 *   node generate-zkjwt-proof-at-pin.mjs \
 *     --aztec-version 5.1.0 --circuit-dir <path> --out <dir> [--crs-path <dir>]
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, statSync } from "fs"
import { join, resolve } from "path"
import { pathToFileURL } from "url"
import { execFileSync } from "child_process"
import { createHash } from "crypto"

const PACKAGE_NAME = "zkJWT"
/** Shared across every VK derivation, proof, and verification at both pins. Poseidon2 + ZK, no IPA. */
const PROOF_SETTINGS = { verifierTarget: "noir-recursive" }
/** bn254 is what the zkJWT circuit needs; a truncated file makes bb silently fetch. */
const REQUIRED_CRS = { "bn254_g1.dat": 64 * 1024 * 1024 }

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1) {
    if (fallback !== undefined) return fallback
    throw new Error(`missing required --${name}`)
  }
  return process.argv[i + 1]
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex")
}

function preflight(aztecVersion, crsPath) {
  const versionDir = `/Users/jack-sw/.aztec/versions/${aztecVersion}`
  const nargo = join(versionDir, "bin/aztec-nargo")
  const bbBinary = join(versionDir, "bin/aztec-bb")
  const bbjs = join(versionDir, "node_modules/@aztec/bb.js/dest/node/index.js")
  const bbjsPkg = join(versionDir, "node_modules/@aztec/bb.js/package.json")

  for (const [label, path] of [["aztec-nargo", nargo], ["aztec-bb", bbBinary], ["bb.js", bbjs]]) {
    if (!existsSync(path)) throw new Error(`pin ${aztecVersion}: ${label} not found at ${path}`)
  }

  // The whole point of this script: prove we got the bb.js we asked for, not the repo's.
  const bbjsVersion = JSON.parse(readFileSync(bbjsPkg, "utf-8")).version
  if (bbjsVersion !== aztecVersion) {
    throw new Error(
      `pin ${aztecVersion}: resolved bb.js reports version ${bbjsVersion} — refusing to produce a hybrid proof`,
    )
  }

  // bb downloads CRS when a file is missing or short. Fail instead; this run is offline.
  const crs = {}
  for (const [file, minBytes] of Object.entries(REQUIRED_CRS)) {
    const p = join(crsPath, file)
    if (!existsSync(p)) throw new Error(`CRS missing: ${p} (offline run cannot download)`)
    const { size } = statSync(p)
    if (size < minBytes) throw new Error(`CRS too small: ${p} is ${size}B, expected >= ${minBytes}B`)
    crs[file] = { path: p, size }
  }

  const nargoVersion = execFileSync(nargo, ["--version"], { encoding: "utf-8" }).trim()
  return { versionDir, nargo, bbBinary, bbjs, bbjsVersion, nargoVersion, crs }
}

async function main() {
  const aztecVersion = arg("aztec-version")
  const circuitDir = resolve(arg("circuit-dir"))
  const outDir = resolve(arg("out"))
  const crsPath = resolve(arg("crs-path", `${process.env.HOME}/.bb-crs`))

  const pin = preflight(aztecVersion, crsPath)
  mkdirSync(outDir, { recursive: true })

  const proverToml = join(circuitDir, "Prover.toml")
  if (!existsSync(proverToml)) throw new Error(`missing ${proverToml} — caller must write it first`)
  const proverTomlBytes = readFileSync(proverToml)

  console.log(`[pin ${aztecVersion}] nargo=${pin.nargoVersion.split("\n")[0]}`)
  console.log(`[pin ${aztecVersion}] bb.js=${pin.bbjsVersion} bb=${pin.bbBinary}`)

  const env = { ...process.env, CRS_PATH: crsPath }
  const targetDir = join(circuitDir, "target")

  console.log(`[pin ${aztecVersion}] compile…`)
  execFileSync(pin.nargo, ["compile"], { cwd: circuitDir, stdio: "inherit", env, timeout: 900_000 })
  console.log(`[pin ${aztecVersion}] execute…`)
  execFileSync(pin.nargo, ["execute"], { cwd: circuitDir, stdio: "inherit", env, timeout: 900_000 })

  const acirPath = join(targetDir, `${PACKAGE_NAME}.json`)
  const acirBytes = readFileSync(acirPath)
  const acir = JSON.parse(acirBytes.toString("utf-8"))
  const witness = readFileSync(join(targetDir, `${PACKAGE_NAME}.gz`))

  // CRS_PATH is what the native bb binary reads; bb.js's own crsPath option only reaches
  // the WASM path, and Barretenberg.new prefers the native socket backend when a binary exists.
  process.env.CRS_PATH = crsPath
  const { Barretenberg, UltraHonkBackend } = await import(pathToFileURL(pin.bbjs).href)

  const api = await Barretenberg.new({ bbPath: pin.bbBinary, crsPath })
  try {
    const backend = new UltraHonkBackend(acir.bytecode, api)

    console.log(`[pin ${aztecVersion}] deriving VK…`)
    const vkBytes = await backend.getVerificationKey(PROOF_SETTINGS)

    console.log(`[pin ${aztecVersion}] proving…`)
    const { proof, publicInputs } = await backend.generateProof(witness, PROOF_SETTINGS)

    console.log(`[pin ${aztecVersion}] verifying locally…`)
    const verified = await backend.verifyProof({ proof, publicInputs }, PROOF_SETTINGS)
    if (!verified) throw new Error(`pin ${aztecVersion}: freshly generated proof failed its own verification`)

    const proofFields = []
    for (let i = 0; i < proof.length; i += 32) {
      proofFields.push("0x" + Buffer.from(proof.subarray(i, i + 32)).toString("hex"))
    }

    // The restore gate later deletes the live target/, so the complete artifact (ACIR *and*
    // ABI) is preserved here — S1 and cell F both read it back.
    copyFileSync(acirPath, join(outDir, `${PACKAGE_NAME}.json`))
    writeFileSync(join(outDir, "vk"), Buffer.from(vkBytes))
    writeFileSync(join(outDir, "Prover.toml"), proverTomlBytes)
    writeFileSync(join(outDir, "proof.json"), JSON.stringify({ proof: proofFields }, null, 2))
    writeFileSync(
      join(outDir, "public_inputs.json"),
      JSON.stringify({ public_inputs: publicInputs }, null, 2),
    )

    const provenance = {
      pin: aztecVersion,
      nargo: { path: pin.nargo, version: pin.nargoVersion },
      bb_binary: pin.bbBinary,
      bbjs: { path: pin.bbjs, version: pin.bbjsVersion },
      crs: pin.crs,
      proof_settings: PROOF_SETTINGS,
      circuit_dir: circuitDir,
      acir_sha256: sha256(acirBytes),
      prover_toml_sha256: sha256(proverTomlBytes),
      vk_sha256: sha256(Buffer.from(vkBytes)),
      vk_base64: Buffer.from(vkBytes).toString("base64"),
      vk_field_count: vkBytes.length / 32,
      proof_field_count: proofFields.length,
      public_input_count: publicInputs.length,
      public_inputs: publicInputs,
      locally_verified: verified,
    }
    writeFileSync(join(outDir, "provenance.json"), JSON.stringify(provenance, null, 2))

    console.log(
      `[pin ${aztecVersion}] done — vk ${provenance.vk_field_count} fields, ` +
        `proof ${provenance.proof_field_count} fields, ${provenance.public_input_count} public inputs`,
    )
    console.log(`[pin ${aztecVersion}] out: ${outDir}`)
  } finally {
    await api.destroy().catch(() => {})
  }
}

try {
  await main()
} catch (e) {
  console.error(`FAILED: ${e.message}`)
  process.exit(1)
}
