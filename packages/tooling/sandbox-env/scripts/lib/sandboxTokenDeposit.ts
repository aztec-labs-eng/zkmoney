import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { depositThroughPortal, type SandboxDepositParams } from "@obsidion/sdk/test"
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  encodeAbiParameters,
  keccak256,
  parseAbi,
  parseAbiParameters,
  parseEther,
  publicActions,
  toHex,
  zeroHash,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { wardOnFork } from "./sandboxFork.js"

const DRIVE_TIMEOUT_MS = 3 * 60 * 1000
const erc20Abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function balanceOf(address holder) view returns (uint256)",
])
/** The storage slots searched for a token's balance mapping. */
const BALANCE_SLOTS = 64n

/**
 * Sets `holder`'s balance of `token` to `amount` by writing anvil storage, for a token nobody here
 * may mint, as a fork's WETH or WBTC. Finds the balance mapping's slot by trying each.
 */
export async function dealToken(
  l1RpcUrl: string,
  token: Address,
  holder: Address,
  amount: bigint,
): Promise<void> {
  const anvil = createTestClient({
    mode: "anvil",
    chain: foundry,
    transport: http(l1RpcUrl),
  }).extend(publicActions)
  const balance = () =>
    anvil.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [holder] })
  for (let slot = 0n; slot < BALANCE_SLOTS; slot++) {
    const index = keccak256(
      encodeAbiParameters(parseAbiParameters("address, uint256"), [holder, slot]),
    )
    const before = (await anvil.getStorageAt({ address: token, slot: index })) ?? zeroHash
    await anvil.setStorageAt({ address: token, index, value: toHex(amount, { size: 32 }) })
    if ((await balance()) === amount) return
    await anvil.setStorageAt({ address: token, index, value: before })
  }
  throw new Error(`found no balance slot of ${token} in its first ${BALANCE_SLOTS} slots`)
}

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
  /** The portal's own asset, which the depositor mints, or is dealt where `deal` is set. */
  token: Address
  deal?: boolean
  portal: Address
  /** Holds ETH; mints `amount` to itself and deposits it. */
  depositorKey: Hex
  recipient: AztecAddress
  amount: bigint
  /** Produces at least one L2 block: the sandbox makes one only for a tx. */
  advance: () => Promise<unknown>
  log?: (entry: Record<string, string>) => void
}

/**
 * Mints or deals `amount` of the token to the depositor and bridges it to `recipient` over the
 * portal. Resolves to the deposit's store params once its L1→L2 message is consumable.
 */
export async function depositSandboxToken(
  opts: SandboxTokenDeposit,
): Promise<SandboxDepositParams> {
  const { l1RpcUrl, token, amount, depositorKey } = opts
  const account = privateKeyToAccount(depositorKey)
  const transport = http(l1RpcUrl)
  if (opts.deal) {
    await dealToken(l1RpcUrl, token, account.address, amount)
  } else {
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
