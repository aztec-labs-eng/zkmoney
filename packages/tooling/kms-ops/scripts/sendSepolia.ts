import { createKmsAccount } from "@obsidion/service-runtime/signers/kmsAccount"
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  http,
  isAddress,
  parseEther,
} from "viem"
import { sepolia } from "viem/chains"
import { resolveKmsRegion } from "./region.js"

const [keyArn, to, amount] = process.argv.slice(2)
if (!keyArn || !to || !amount) {
  console.error("Usage: pnpm send:sepolia <kms-key-arn-or-id> <to-address> <amount-eth>")
  process.exit(1)
}
if (!isAddress(to)) {
  console.error(`Invalid recipient address: ${to}`)
  process.exit(1)
}

const rpcUrl = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"
const publicClient = createPublicClient({ chain: sepolia, transport: http(rpcUrl) })
const chainId = await publicClient.getChainId()
if (chainId !== sepolia.id) {
  throw new Error(`RPC chainId is ${chainId}, not Sepolia (${sepolia.id}). Check SEPOLIA_RPC_URL.`)
}

const account = await createKmsAccount({ keyArn, region: resolveKmsRegion(keyArn) })
const balance = await publicClient.getBalance({ address: account.address })
console.error(`from:    ${account.address}`)
console.error(`balance: ${formatEther(balance)} ETH`)
console.error(`to:      ${to}`)
console.error(`amount:  ${amount} ETH`)

const value = parseEther(amount)
if (balance <= value) {
  throw new Error(
    `Insufficient balance to cover ${amount} ETH + gas. Fund ${account.address} on Sepolia first.`,
  )
}

const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpcUrl) })
console.error("signing via KMS and broadcasting…")
const hash = await wallet.sendTransaction({ to, value })
console.error(`tx sent: ${hash}`)
console.error(`explorer: https://sepolia.etherscan.io/tx/${hash}`)

const receipt = await publicClient.waitForTransactionReceipt({ hash })
console.error(
  `status:  ${receipt.status}  block: ${receipt.blockNumber}  gasUsed: ${receipt.gasUsed}`,
)
console.error(
  `balance: ${formatEther(await publicClient.getBalance({ address: account.address }))} ETH`,
)
console.log(hash)
