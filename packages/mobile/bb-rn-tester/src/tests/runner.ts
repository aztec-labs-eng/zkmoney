import { BarretenbergNative, BarretenbergApiNative, Crs, GrumpkinCrs } from "@aztec/bb.js"
import type { TestResult, FixtureFile } from "./types"
import { runPedersenTests } from "./pedersen"
import { runPoseidon2Tests } from "./poseidon2"
import { runBlake2sTests } from "./blake2s"
import { runAesTests } from "./aes"
import { runGrumpkinTests } from "./grumpkin"
import { runSecp256k1Tests } from "./secp256k1"
import { runEcdsaK1Tests } from "./ecdsa-k1"
import { runEcdsaR1Tests } from "./ecdsa-r1"
import { runSchnorrTests } from "./schnorr"
import { runBn254Tests } from "./bn254"
import { runSelfConsistencyTests } from "./self-consistency"
import { runSyncShimTests } from "./sync-shim"

// Import fixture JSON files (Metro resolves these at bundle time)
import pedersenFixtures from "../../fixtures/pedersen.json"
import poseidon2Fixtures from "../../fixtures/poseidon2.json"
import blake2sFixtures from "../../fixtures/blake2s.json"
import aesFixtures from "../../fixtures/aes.json"
import grumpkinFixtures from "../../fixtures/grumpkin.json"
import secp256k1Fixtures from "../../fixtures/secp256k1.json"
import ecdsaK1Fixtures from "../../fixtures/ecdsa-k1.json"
import ecdsaR1Fixtures from "../../fixtures/ecdsa-r1.json"
import schnorrFixtures from "../../fixtures/schnorr.json"
import bn254Fixtures from "../../fixtures/bn254.json"

interface CategoryRunner {
  name: string
  fixtures: FixtureFile
  runner: (api: BarretenbergApiNative, fixtures: FixtureFile) => Promise<TestResult[]>
}

const categories: CategoryRunner[] = [
  { name: "pedersen", fixtures: pedersenFixtures as FixtureFile, runner: runPedersenTests },
  { name: "poseidon2", fixtures: poseidon2Fixtures as FixtureFile, runner: runPoseidon2Tests },
  { name: "blake2s", fixtures: blake2sFixtures as FixtureFile, runner: runBlake2sTests },
  { name: "aes", fixtures: aesFixtures as FixtureFile, runner: runAesTests },
  { name: "grumpkin", fixtures: grumpkinFixtures as FixtureFile, runner: runGrumpkinTests },
  { name: "secp256k1", fixtures: secp256k1Fixtures as FixtureFile, runner: runSecp256k1Tests },
  { name: "ecdsa-k1", fixtures: ecdsaK1Fixtures as FixtureFile, runner: runEcdsaK1Tests },
  { name: "ecdsa-r1", fixtures: ecdsaR1Fixtures as FixtureFile, runner: runEcdsaR1Tests },
  { name: "schnorr", fixtures: schnorrFixtures as FixtureFile, runner: runSchnorrTests },
  { name: "bn254", fixtures: bn254Fixtures as FixtureFile, runner: runBn254Tests },
]

export async function runAllTests(
  onProgress: (results: TestResult[]) => void,
): Promise<TestResult[]> {
  // Initialize SRS (required for BN254 G1/G2 operations)
  console.log("Initializing SRS...")
  const bb = await BarretenbergNative.initSingleton()
  await Crs.new(2 ** 20, undefined, bb)
  await GrumpkinCrs.new(2 ** 16 + 1, undefined, bb)
  console.log("SRS initialized")

  const api = bb as BarretenbergApiNative
  const allResults: TestResult[] = []

  for (const { name, fixtures, runner } of categories) {
    console.log(`Running ${name} tests...`)
    try {
      const results = await runner(api, fixtures)
      for (const r of results) {
        if (r.status === "fail") {
          console.log(`  FAIL: ${r.name} | ${r.error || `expected=${r.expected} actual=${r.actual}`}`)
        }
      }
      allResults.push(...results)
      onProgress([...allResults])
    } catch (err: any) {
      allResults.push({
        name: `${name}_category_error`,
        category: name,
        status: "fail",
        error: err.message,
      })
      onProgress([...allResults])
    }
  }

  // Self-consistency tests (no fixtures needed)
  console.log("Running self-consistency tests...")
  try {
    const selfResults = await runSelfConsistencyTests(api)
    for (const r of selfResults) {
      if (r.status === "fail") {
        console.log(`  FAIL: ${r.name} | ${r.error || `expected=${r.expected} actual=${r.actual}`}`)
      }
    }
    allResults.push(...selfResults)
    onProgress([...allResults])
  } catch (err: any) {
    allResults.push({
      name: "self_consistency_error",
      category: "self-consistency",
      status: "fail",
      error: err.message,
    })
    onProgress([...allResults])
  }

  // Sync-shim differential tests (no fixtures needed)
  console.log("Running sync-shim tests...")
  try {
    const shimResults = await runSyncShimTests(api)
    for (const r of shimResults) {
      if (r.status === "fail") {
        console.log(`  FAIL: ${r.name} | ${r.error || `expected=${r.expected} actual=${r.actual}`}`)
      }
    }
    allResults.push(...shimResults)
    onProgress([...allResults])
  } catch (err: any) {
    allResults.push({
      name: "sync_shim_error",
      category: "sync-shim",
      status: "fail",
      error: err.message,
    })
    onProgress([...allResults])
  }

  return allResults
}
