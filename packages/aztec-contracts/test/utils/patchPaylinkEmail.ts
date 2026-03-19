/**
 * Patches PaylinkEmail hardcoded addresses (split across lib and contract),
 * recompiles via the build script, and provides a restore function.
 *
 * Also updates EXPECTED_PAYLINK_CLASS_IDS in memory with the freshly
 * compiled class ID so the assertion passes at runtime.
 *
 * Shared constants (TOKEN_ADDRESS) live in the paylink_note lib.
 * EMAIL_REGISTRY_ADDRESS lives in the contract.
 *
 * Usage:
 *   const restore = await patchAndCompilePaylinkEmail({
 *     tokenAddress: "0x...",
 *     emailRegistryAddress: "0x...",
 *   })
 *   // ... deploy and call deposit / claim ...
 *   restore()  // restores original files
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync, unlinkSync } from "fs"
import { execSync } from "child_process"
import { resolve } from "path"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { EXPECTED_PAYLINK_CLASS_IDS } from "../../src/services/PaylinkService"
import { ContractName } from "../../src/services/contractService/types"

const REPO_ROOT = resolve(__dirname, "../../../../")

// Shared constants live in the lib
const LIB_SRC = resolve(
  REPO_ROOT,
  "packages/aztec-contracts/contracts/libs/paylink_note/src/lib.nr",
)
const LIB_BACKUP = LIB_SRC + ".bak"

// EMAIL_REGISTRY_ADDRESS lives in the contract
const CONTRACT_SRC = resolve(
  REPO_ROOT,
  "packages/aztec-contracts/contracts/paylink/paylink_email/src/main.nr",
)
const CONTRACT_BACKUP = CONTRACT_SRC + ".bak"

interface PatchAddresses {
  emailRegistryAddress?: string
  tokenAddress?: string
}

type GlobalDef = { type: "AztecAddress" | "EthAddress" | "Field"; value: string }

function patchFile(filePath: string, globals: Record<string, GlobalDef>) {
  let source = readFileSync(filePath, "utf-8")

  for (const [name, def] of Object.entries(globals)) {
    let placeholder: RegExp
    let replacement: string

    if (def.type === "Field") {
      placeholder = new RegExp(`global ${name}: Field = [0-9a-fA-Fx]+;`)
      replacement = `global ${name}: Field = ${def.value};`
    } else {
      placeholder = new RegExp(
        `global ${name}: ${def.type} = ${def.type}::from_field\\([0-9a-fA-Fx]+\\);`,
      )
      replacement = `global ${name}: ${def.type} = ${def.type}::from_field(${def.value});`
    }

    if (placeholder.test(source)) {
      source = source.replace(placeholder, replacement)
    }
  }

  writeFileSync(filePath, source)
}

export async function patchAndCompilePaylinkEmail(addresses: PatchAddresses): Promise<() => void> {
  // 1. Backup originals
  copyFileSync(LIB_SRC, LIB_BACKUP)
  copyFileSync(CONTRACT_SRC, CONTRACT_BACKUP)

  const restore = () => {
    if (existsSync(LIB_BACKUP)) {
      copyFileSync(LIB_BACKUP, LIB_SRC)
      unlinkSync(LIB_BACKUP)
    }
    if (existsSync(CONTRACT_BACKUP)) {
      copyFileSync(CONTRACT_BACKUP, CONTRACT_SRC)
      unlinkSync(CONTRACT_BACKUP)
    }
  }

  try {
    // 2. Patch shared constants in lib
    const libGlobals: Record<string, GlobalDef> = {}
    if (addresses.tokenAddress) {
      libGlobals.TOKEN_ADDRESS = { type: "AztecAddress", value: addresses.tokenAddress }
    }
    if (Object.keys(libGlobals).length > 0) {
      patchFile(LIB_SRC, libGlobals)
    }

    // 3. Patch contract-specific constants
    const contractGlobals: Record<string, GlobalDef> = {}
    if (addresses.emailRegistryAddress) {
      contractGlobals.EMAIL_REGISTRY_ADDRESS = {
        type: "AztecAddress",
        value: addresses.emailRegistryAddress,
      }
    }
    if (Object.keys(contractGlobals).length > 0) {
      patchFile(CONTRACT_SRC, contractGlobals)
    }

    // 4. Compile — explicitly set VERSION to avoid inheriting stale env values
    const version = JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf-8"))
      .scripts["update-versions"].match(/--newVersion\s+([\w.-]+)/)?.[1]
    execSync(`bash ${REPO_ROOT}/scripts/build_contracts.sh -c paylink_email`, {
      cwd: REPO_ROOT,
      stdio: "inherit",
      env: { ...process.env, VERSION: version ?? "" },
    })

    // 5. Update expected class ID in memory
    const artifactJsonPath = resolve(
      REPO_ROOT,
      "packages/aztec-contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const artifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    const classId = (await getContractClassFromArtifact(artifact)).id.toString()
    EXPECTED_PAYLINK_CLASS_IDS["paylinkEmail" as ContractName] = classId
  } catch (err) {
    restore()
    throw err
  }

  return restore
}
