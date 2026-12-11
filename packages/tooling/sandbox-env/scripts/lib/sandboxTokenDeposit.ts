import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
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

const DRIVE_TIMEOUT_MS = 3 * 60 * 1000
const erc20Abi = parseAbi(["function mint(address to, uint256 amount)"])

/**
 * A new L1 key holding ETH, which may mint a fork's DAI. A depositor of its own shares a nonce with
 * no sandbox signer: the relayer signs as the deployer.
 */
export async function fundedDepositorKey(l1RpcUrl: string): Promise<Hex> {
  const key = generatePrivateKey()
  const { address } = privateKeyToAccount(key)
  const anvil = createTestClient({
    mode: "anvil",
    chain: foundry,
    transport: http(l1RpcUrl),
  }).extend(publicActions)
  await anvil.setBalance({ address, value: parseEther("1") })
  await wardOnFork(anvil, address)
  return key
}

export interface SandboxTokenDeposit {
  l1RpcUrl: string
  node: AztecNode
  /** The portal's own asset, which the depositor mints. */
  token: Address
  portal: Address
  /** Holds ETH; mints `amount` to itself and deposits it. */
  depositorKey: Hex
  recipient: AztecAddress
  amount: bigint
  /** The secret the deposit's commitment opens to with `recipient`; random when absent. */
  secret?: Fr
  /** Produces at least one L2 block: the sandbox makes one only for a tx. */
  advance: () => Promise<unknown>
  log?: (entry: Record<string, string>) => void
}

/**
 * Mints `amount` of the sandbox token to the depositor and bridges it to `recipient` over the
 * portal. Resolves to the deposit's store params once its L1→L2 message is consumable.
 */
export async function depositSandboxToken(
  opts: SandboxTokenDeposit,
): Promise<SandboxDepositParams> {
  const { l1RpcUrl, token, amount, depositorKey } = opts
  const account = privateKeyToAccount(depositorKey)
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
  return depositThroughPortal({
    l1RpcUrl,
    node: opts.node,
    token,
    portal: opts.portal,
    depositorKey,
    recipient: opts.recipient,
    amount,
    secret: opts.secret,
    advance: opts.advance,
    timeoutMs: DRIVE_TIMEOUT_MS,
    log: opts.log,
  })
}
