import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { depositThroughPortal, type SandboxDepositParams } from "@obsidion/sdk/test"
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  parseAbi,
  parseEther,
  publicActions,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { wardOnFork } from "./sandboxFork.js"
import { wrapEth } from "./sandboxWeth.js"

const DRIVE_TIMEOUT_MS = 3 * 60 * 1000
const erc20Abi = parseAbi(["function mint(address to, uint256 amount)"])

export async function fundedDepositorKey(l1RpcUrl: string, wraps = 0n): Promise<Hex> {
  const key = generatePrivateKey()
  const { address } = privateKeyToAccount(key)
  const anvil = createTestClient({
    mode: "anvil",
    chain: foundry,
    transport: http(l1RpcUrl),
  }).extend(publicActions)
  await anvil.setBalance({ address, value: parseEther("1") + wraps })
  await wardOnFork(anvil, address)
  return key
}

export interface SandboxTokenDeposit {
  l1RpcUrl: string
  node: AztecNode
  token: Address
  wrap?: boolean
  portal: Address
  depositorKey: Hex
  recipient: AztecAddress
  amount: bigint
  advance: () => Promise<unknown>
  log?: (entry: Record<string, string>) => void
}

export async function depositSandboxToken(
  opts: SandboxTokenDeposit,
): Promise<SandboxDepositParams> {
  const { l1RpcUrl, token, amount, depositorKey } = opts
  const account = privateKeyToAccount(depositorKey)
  if (opts.wrap) {
    await wrapEth({ l1RpcUrl, senderKey: depositorKey, weth: token, amount })
  } else {
    const transport = http(l1RpcUrl)
    const walletClient = createWalletClient({ account, chain: foundry, transport })
    await createPublicClient({ chain: foundry, transport }).waitForTransactionReceipt({
      hash: await walletClient.writeContract({
        address: token,
        abi: erc20Abi,
        functionName: "mint",
        args: [account.address, amount],
      }),
    })
  }
  return depositThroughPortal({
    l1RpcUrl,
    node: opts.node,
    token,
    portal: opts.portal,
    depositorKey,
    recipient: opts.recipient,
    amount,
    advance: opts.advance,
    timeoutMs: DRIVE_TIMEOUT_MS,
    log: opts.log,
  })
}
