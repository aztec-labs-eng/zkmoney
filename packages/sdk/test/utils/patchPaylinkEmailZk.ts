/**
 * Patches PaylinkEmail hardcoded addresses for the zkJWT happy-path test,
 * recompiles, and provides restore.
 *
 * The branch merged the old paylink_email_zk contract into paylink_email, so
 * this helper and patchPaylinkEmail.ts now target the same source. They share
 * .bak file paths — do not run concurrently.
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync, unlinkSync } from "fs"
import { execSync } from "child_process"
import { resolve } from "path"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { EXPECTED_PAYLINK_CLASS_IDS } from "@obsidion/core/constants"
import { ContractName } from "@obsidion/contracts"

const REPO_ROOT = resolve(__dirname, "../../../../")

const LIB_SRC = resolve(REPO_ROOT, "packages/contracts/contracts/libs/paylink_note/src/lib.nr")
const LIB_BACKUP = LIB_SRC + ".bak"

const CONTRACT_SRC = resolve(
  REPO_ROOT,
  "packages/contracts/contracts/paylink/paylink_email/src/main.nr",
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

    if (def.type === "Field") {
      placeholder = new RegExp(
        `((?:pub\\s+)?global\\s+${name}\\s*:\\s*Field\\s*=\\s*)[0-9a-fA-Fx]+(\\s*;)`,
      )
    } else {
      placeholder = new RegExp(
        `((?:pub\\s+)?global\\s+${name}\\s*:\\s*${def.type}\\s*=\\s*${def.type}::from_field\\(\\s*)[0-9a-fA-Fx]+(\\s*,?\\s*\\)\\s*;)`,
      )
    }

    if (!placeholder.test(source)) {
      throw new Error(`Could not patch ${name} in ${filePath}`)
    }

    source = source.replace(placeholder, (_match, prefix: string, suffix: string) => {
      return `${prefix}${def.value}${suffix}`
    })
  }

  writeFileSync(filePath, source)
}

export async function patchAndCompilePaylinkEmailZk(
  addresses: PatchAddresses,
): Promise<() => void> {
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
    const libGlobals: Record<string, GlobalDef> = {}
    if (addresses.tokenAddress) {
      libGlobals.TOKEN_ADDRESS = { type: "AztecAddress", value: addresses.tokenAddress }
    }
    if (Object.keys(libGlobals).length > 0) {
      patchFile(LIB_SRC, libGlobals)
    }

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

    const version = JSON.parse(readFileSync(resolve(REPO_ROOT, "package.json"), "utf-8")).scripts[
      "update-versions"
    ].match(/--newVersion\s+([\w.-]+)/)?.[1]
    execSync(`bash ${REPO_ROOT}/scripts/build_contracts.sh -c paylink_email`, {
      cwd: REPO_ROOT,
      stdio: "inherit",
      env: { ...process.env, VERSION: version ?? "" },
    })

    const artifactJsonPath = resolve(
      REPO_ROOT,
      "packages/contracts/src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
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
