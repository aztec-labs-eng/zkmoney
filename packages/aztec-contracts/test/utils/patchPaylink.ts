/**
 * Patches the shared TOKEN_ADDRESS in paylink_note lib,
 * recompiles a specified paylink contract, and provides a restore function.
 *
 * TOKEN_ADDRESS lives in contracts/libs/paylink_note/src/lib.nr
 * and is shared across all paylink flavors.
 *
 * Usage:
 *   const restore = patchAndCompilePaylink("paylink_twitter", {
 *     tokenAddress: "0x...",
 *   })
 *   // ... deploy and call deposit / claim ...
 *   restore()  // restores original lib.nr
 */

import { readFileSync, writeFileSync, copyFileSync, existsSync, unlinkSync } from "fs"
import { execSync } from "child_process"
import { resolve } from "path"

const REPO_ROOT = resolve(__dirname, "../../../../")

const LIB_SRC = resolve(
  REPO_ROOT,
  "packages/aztec-contracts/contracts/libs/paylink_note/src/lib.nr",
)
const LIB_BACKUP = LIB_SRC + ".bak"

interface PatchAddresses {
  tokenAddress: string
}

function patchTokenAddress(filePath: string, tokenAddress: string) {
  let source = readFileSync(filePath, "utf-8")

  const placeholder = /global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field\([0-9a-fA-Fx]+\);/
  const replacement = `global TOKEN_ADDRESS: AztecAddress = AztecAddress::from_field(${tokenAddress});`

  if (placeholder.test(source)) {
    source = source.replace(placeholder, replacement)
  }

  writeFileSync(filePath, source)
}

/**
 * Patch TOKEN_ADDRESS in paylink_note lib and compile the specified contract.
 * @param contractName - The contract to compile (e.g. "paylink_twitter", "paylink_zkp_name")
 * @param addresses - Object containing the tokenAddress to patch
 * @returns A restore function that reverts the lib source to its original state
 */
export function patchAndCompilePaylink(
  contractName: string,
  addresses: PatchAddresses,
): () => void {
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
  } catch (err) {
    restore()
    throw err
  }

  return restore
}
