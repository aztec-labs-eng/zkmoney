/**
 * Patches PaylinkEmail hardcoded addresses (split across lib and contract),
 * recompiles via the build script, and provides a restore function.
 *
 * Shared constants (TOKEN_ADDRESS, TOKEN_BRIDGE_ADDRESS, PORTAL_ADDRESS, L1_CHAIN_ID)
 * live in the paylink_note lib. EMAIL_REGISTRY_ADDRESS lives in the contract.
 *
 * Usage:
 *   const restore = patchAndCompilePaylinkEmail({
 *     tokenBridgeAddress: "0x...",
 *     portalAddress: "0x...",
 *     l1ChainId: "31337",
 *   })
 *   // ... deploy and call deposit_l2 / deposit_l1 ...
 *   restore()  // restores original files
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync, unlinkSync } from "fs"
import { execSync } from "child_process"
import { resolve } from "path"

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
  tokenBridgeAddress: string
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

export function patchAndCompilePaylinkEmail(addresses: PatchAddresses): () => void {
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
    const libGlobals: Record<string, GlobalDef> = {
      TOKEN_BRIDGE_ADDRESS: { type: "AztecAddress", value: addresses.tokenBridgeAddress },
    }
    if (addresses.tokenAddress) {
      libGlobals.TOKEN_ADDRESS = { type: "AztecAddress", value: addresses.tokenAddress }
    }
    patchFile(LIB_SRC, libGlobals)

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

    // 4. Compile
    execSync(`bash ${REPO_ROOT}/scripts/build_contracts.sh -c paylink_email`, {
      cwd: REPO_ROOT,
      stdio: "inherit",
    })
  } catch (err) {
    restore()
    throw err
  }

  return restore
}
