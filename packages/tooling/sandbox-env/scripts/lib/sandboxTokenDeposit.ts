/**
 * Mints the pinned bridge's sandbox token to the deployer and deposits it through the portal to an
 * L2 recipient, returning the params the recipient's PXE stores the deposit with.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ANVIL_TEST_MNEMONIC } from "@obsidion/core/constants"
import { depositThroughPortal } from "@obsidion/sdk/test"
import type { SandboxDepositParams } from "@obsidion/sdk/test"
import { createPublicClient, createWalletClient, http, parseAbi, toHex } from "viem"
import type { Address } from "viem"
import { mnemonicToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { readSandboxManifest, sandboxPortal, sandboxTuple } from "../sandboxManifest.js"
import { SANDBOX_MANIFEST_PATH } from "../sandboxPaths.js"
import { WalletError } from "@obsidion/core/errors"

const DRIVE_TIMEOUT_MS = 3 * 60 * 1000

const mintAbi = parseAbi(["function mint(address to, uint256 amount)"])

export async function depositSandboxToken(params: {
  l1RpcUrl: string
  node: AztecNode
  recipient: AztecAddress
  amount: bigint
  /** Produces at least one L2 block. */
  advance: () => Promise<unknown>
  log?: (entry: Record<string, string>) => void
}): Promise<SandboxDepositParams> {
  const { l1RpcUrl, amount } = params
  const tuple = sandboxTuple(readSandboxManifest(SANDBOX_MANIFEST_PATH), sandboxPortal())
  const portal = tuple.portal as Address
  const token = tuple.token as Address
  if (!portal || !token) throw new WalletError("config.invalid", "manifest lacks portal/token")

  // The deployer owns the token's mint; it deposits its own fresh balance.
  const account = mnemonicToAccount(ANVIL_TEST_MNEMONIC)
  const publicClient = createPublicClient({ chain: foundry, transport: http(l1RpcUrl) })
  const walletClient = createWalletClient({ account, chain: foundry, transport: http(l1RpcUrl) })
  params.log?.({ operation: "mint", token, amount: String(amount) })
  await publicClient.waitForTransactionReceipt({
    hash: await walletClient.writeContract({
      address: token,
      abi: mintAbi,
      functionName: "mint",
      args: [account.address, amount],
    }),
  })
  return depositThroughPortal({
    l1RpcUrl,
    node: params.node,
    token,
    portal,
    depositorKey: toHex(account.getHdKey().privateKey!),
    recipient: params.recipient as never,
    amount,
    advance: params.advance,
    timeoutMs: DRIVE_TIMEOUT_MS,
    log: params.log,
  })
}
