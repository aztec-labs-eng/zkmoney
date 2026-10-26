/**
 * Flips the AI call demo's toggle swap, as its attacker owner. `evil` sends the swap output to the owner; `honest`
 * sends it to the receiver. The `CallExecutor` output check makes an evil swap fall back.
 *
 *   pnpm ai-call:toggle evil|honest|status
 */
import { resolve } from "node:path"
import { AiCallToggleSwapAbi } from "@oxide/l1-contracts/abis/AiCallToggleSwap.js"
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { DEFAULT_ATTACKER_KEY } from "./deploySandboxAiCall.js"
import { DEFAULT_L1_RPC_URL } from "./deploySandboxOxide.js"
import { readSandboxManifest, sandboxPortal } from "./sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "./sandboxPaths.js"

async function main(): Promise<void> {
  const mode = process.argv[2]
  if (mode !== "evil" && mode !== "honest" && mode !== "status") {
    throw new Error("usage: pnpm ai-call:toggle evil|honest|status")
  }
  const l1RpcUrl = process.env.L1_RPC_URL || DEFAULT_L1_RPC_URL
  const manifest = readSandboxManifest(
    resolve(process.env.OXIDE_SANDBOX_MANIFEST_PATH || SANDBOX_MANIFEST_PATH),
  )
  const portal = sandboxPortal().toLowerCase()
  const demo = manifest.deployments.find((d) => d.portal.toLowerCase() === portal)?.aiCallDemo as
    | { toggle: Address }
    | undefined
  if (!demo)
    throw new Error("the sandbox has no AI call demo; run pnpm oxide:sandbox:deploy-ai-call")

  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  if (mode !== "status") {
    const account = privateKeyToAccount(
      (process.env.AI_CALL_ATTACKER_KEY || DEFAULT_ATTACKER_KEY) as Hex,
    )
    const hash = await createWalletClient({
      account,
      chain: foundry,
      transport: http(l1RpcUrl),
    }).writeContract({
      address: demo.toggle,
      abi: AiCallToggleSwapAbi,
      functionName: "setEvil",
      args: [mode === "evil"],
    })
    const receipt = await publicClient.waitForTransactionReceipt({ hash })
    if (receipt.status !== "success") throw new Error(`setEvil reverted (${hash})`)
  }
  const evil = await publicClient.readContract({
    address: demo.toggle,
    abi: AiCallToggleSwapAbi,
    functionName: "evil",
  })
  console.log(`toggle ${demo.toggle} is ${evil ? "EVIL: it pays its owner" : "honest"}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
