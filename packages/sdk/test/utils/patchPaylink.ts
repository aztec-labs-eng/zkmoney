/**
 * Patches the shared TOKEN_ADDRESS in paylink_note lib,
 * recompiles a specified paylink contract, and provides a restore function.
 *
 * Also updates EXPECTED_PAYLINK_CLASS_IDS in memory with the freshly
 * compiled class ID so the assertion passes at runtime.
 *
 * TOKEN_ADDRESS lives in contracts/libs/paylink_note/src/lib.nr
 * and is shared across all paylink flavors.
 *
 * Usage:
 *   const restore = await patchAndCompilePaylink("paylink_twitter", {
 *     tokenAddress: "0x...",
 *   })
 *   // ... deploy and call deposit / claim ...
 *   restore()  // restores original lib.nr
 */

import { readFileSync, readdirSync, writeFileSync, copyFileSync, existsSync, unlinkSync } from "fs"
import { execSync } from "child_process"
import { resolve } from "path"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
import { ContractName } from "@obsidion/contracts"

const REPO_ROOT = resolve(__dirname, "../../../../")

const LIB_SRC = resolve(
  REPO_ROOT,
  "packages/contracts/contracts/libs/paylink_note/src/lib.nr",
)
const LIB_BACKUP = LIB_SRC + ".bak"

interface PatchAddresses {
  tokenAddress: string
}

/** Maps contract directory names to EXPECTED_PAYLINK_CLASS_IDS keys */
const DIR_TO_CONTRACT_NAME: Record<string, ContractName> = {
  paylink_direct: "paylinkDirect" as ContractName,
  paylink_twitter: "paylinkTwitter" as ContractName,
  paylink_zkp_name: "paylinkZKPName" as ContractName,
}

function patchTokenAddress(filePath: string, tokenAddress: string) {
  let source = readFileSync(filePath, "utf-8")

  const placeholder =
    /((?:pub\s+)?global\s+TOKEN_ADDRESS\s*:\s*AztecAddress\s*=\s*AztecAddress::from_field\(\s*)[0-9a-fA-Fx]+(\s*,?\s*\)\s*;)/

  if (!placeholder.test(source)) {
    throw new Error(`Could not patch TOKEN_ADDRESS in ${filePath}`)
  }

  source = source.replace(placeholder, (_match, prefix: string, suffix: string) => {
    return `${prefix}${tokenAddress}${suffix}`
  })
  writeFileSync(filePath, source)
}

/**
 * Patch TOKEN_ADDRESS in paylink_note lib, compile the specified contract,
 * and update the expected class ID in memory.
 *
 * @param contractName - The contract to compile (e.g. "paylink_twitter", "paylink_zkp_name")
 * @param addresses - Object containing the tokenAddress to patch
 * @returns A restore function that reverts the lib source to its original state
 */
export async function patchAndCompilePaylink(
  contractName: string,
  addresses: PatchAddresses,
): Promise<() => void> {
  // 1. Backup original
  copyFileSync(LIB_SRC, LIB_BACKUP)

  const restore = () => {
    if (existsSync(LIB_BACKUP)) {
      copyFileSync(LIB_BACKUP, LIB_SRC)
      unlinkSync(LIB_BACKUP)
    }
  }

  try {
    // 2. Patch TOKEN_ADDRESS in shared lib
    patchTokenAddress(LIB_SRC, addresses.tokenAddress)

    // 3. Compile the specified contract
    execSync(`bash ${REPO_ROOT}/scripts/build_contracts.sh -c ${contractName}`, {
      cwd: REPO_ROOT,
      stdio: "inherit",
    })

    // 4. Update expected class ID in memory
    const contractType = DIR_TO_CONTRACT_NAME[contractName]
    if (contractType) {
      const artifactDir = resolve(
        REPO_ROOT,
        `packages/contracts/src/artifacts/target/${contractName}`,
      )
      const jsonFile = readdirSync(artifactDir).find(
        (f) => f.endsWith(".json") && !f.endsWith(".bak"),
      )
      if (jsonFile) {
        const artifact = loadContractArtifact(
          JSON.parse(readFileSync(resolve(artifactDir, jsonFile), "utf-8")) as NoirCompiledContract,
        )
        const classId = (await getContractClassFromArtifact(artifact)).id.toString()
        EXPECTED_PAYLINK_CLASS_IDS[contractType] = classId
      }
    }
  } catch (err) {
    restore()
    throw err
  }

  return restore
}
