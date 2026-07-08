/**
 * allowlist-bundler — operator tool: authorize the account-service's bundler EOA on the
 * OxidePaymaster so its sponsored ops validate.
 *
 * The paymaster's `_validatePaymasterUserOp` rejects any `handleOps` whose `tx.origin` is not in
 * `$allowedBundler`, and `setBundlerAllowed` is `onlyOwner`. This reads the live state and, when
 * needed, sends `setBundlerAllowed(bundler, true)` from the owner key. It is idempotent — a no-op
 * when the bundler is already allowed — so it is safe to re-run after every oxide bump: a freshly
 * redeployed paymaster only carries its constructor `_firstAllowedBundler`, so our EOA must be
 * re-added.
 *
 * Config comes from account-service/.env:
 *   OXIDE_ACCOUNT_L1_RPC_URL, OXIDE_ACCOUNT_CHAIN_ID, OXIDE_ACCOUNT_PAYMASTER
 *   OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY          — the EOA to allow (generated + persisted if unset)
 *   OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY — the sponsor signer (checked against on-chain signer())
 *   OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY  — the deployer/owner that sends setBundlerAllowed; a
 *                                                distinct key from the signer. Pass it CLI-prefixed to
 *                                                avoid persisting the deployer key; falls back to signer.
 *
 *   tsx scripts/allowlist-bundler.ts [--dry-run]
 */

import { readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { config as loadEnv } from "dotenv"
import {
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  formatEther,
  getAddress,
  http,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry, mainnet, sepolia } from "viem/chains"
import { OxidePaymasterAbi } from "@oxide/l1-contracts"

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ENV_PATH = resolve(SCRIPT_DIR, "../.env")
loadEnv({ path: ENV_PATH })

const DRY_RUN = process.argv.includes("--dry-run")

function chainFor(chainId: bigint) {
  if (chainId === 1n) return mainnet
  if (chainId === 11155111n) return sepolia
  if (chainId === 31337n) return foundry
  throw new Error(`unsupported OXIDE_ACCOUNT_CHAIN_ID ${chainId}`)
}

function reqEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} is required (set it in account-service/.env)`)
  return v
}

function asKey(name: string, v: string): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`${name} must be a 0x-prefixed 32-byte private key`)
  return v as Hex
}

/** The bundler key, generating + persisting one to .env when unset (a fresh EOA we control). */
function ensureBundlerKey(): Hex {
  const existing = process.env.OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY
  if (existing) return asKey("OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY", existing)

  const key = generatePrivateKey()
  const address = privateKeyToAccount(key).address
  const line = `OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY=${key}`
  const env = readFileSync(ENV_PATH, "utf8")
  const next = /^OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY=.*$/m.test(env)
    ? env.replace(/^OXIDE_ACCOUNT_BUNDLER_PRIVATE_KEY=.*$/m, line)
    : `${env.trimEnd()}\n${line}\n`
  writeFileSync(ENV_PATH, next)
  console.log(`Generated bundler EOA ${address} and wrote its key to .env`)
  console.log(`   Fund ${address} with Sepolia ETH — it pays gas to relay handleOps.`)
  return key
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

async function main() {
  const rpcUrl = reqEnv("OXIDE_ACCOUNT_L1_RPC_URL")
  const chainId = BigInt(process.env.OXIDE_ACCOUNT_CHAIN_ID ?? "11155111")
  const paymaster = getAddress(reqEnv("OXIDE_ACCOUNT_PAYMASTER"))
  const signerKey = asKey(
    "OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY",
    reqEnv("OXIDE_ACCOUNT_PAYMASTER_SIGNER_PRIVATE_KEY"),
  )
  const signer = privateKeyToAccount(signerKey)
  // The paymaster owner (deployer) authorizes bundlers via setBundlerAllowed — a distinct key from the
  // sponsor signer. Provide OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY (CLI-prefixed so the deployer key
  // need not be persisted); it falls back to the signer key for deployments where the two coincide.
  const ownerEnv = process.env.OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY
  const owner = privateKeyToAccount(
    ownerEnv ? asKey("OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY", ownerEnv) : signerKey,
  )
  const bundler = privateKeyToAccount(ensureBundlerKey())

  const chain = chainFor(chainId)
  const publicClient = createPublicClient({ chain, transport: http(rpcUrl), ccipRead: false })
  const read = (functionName: string, args: readonly unknown[] = []) =>
    publicClient.readContract({ address: paymaster, abi: OxidePaymasterAbi, functionName, args } as any)

  const [onChainOwner, onChainSigner, allowed, ownerBalance, bundlerBalance] = (await Promise.all([
    read("owner"),
    read("signer"),
    read("$allowedBundler", [bundler.address]),
    publicClient.getBalance({ address: owner.address }),
    publicClient.getBalance({ address: bundler.address }),
  ])) as [Address, Address, boolean, bigint, bigint]

  console.log(`paymaster         ${paymaster}`)
  console.log(`on-chain owner    ${onChainOwner}`)
  console.log(`on-chain signer   ${onChainSigner}`)
  console.log(`sponsor signer    ${signer.address}  ${eq(signer.address, onChainSigner) ? "✓ matches" : "✗ MISMATCH"}`)
  console.log(
    `owner key         ${owner.address}  ${eq(owner.address, onChainOwner) ? "✓ matches" : "✗ NOT the owner"}`,
  )
  console.log(`bundler EOA       ${bundler.address}  allowed=${allowed}`)
  console.log(`owner balance     ${formatEther(ownerBalance)} ETH`)
  console.log(`bundler balance   ${formatEther(bundlerBalance)} ETH`)

  if (allowed) {
    console.log("\nBundler already allowlisted — nothing to do.")
    return
  }
  if (!eq(owner.address, onChainOwner)) {
    throw new Error(
      `owner key derives to ${owner.address}, but the paymaster owner is ${onChainOwner}. setBundlerAllowed ` +
        `is onlyOwner — set OXIDE_ACCOUNT_PAYMASTER_OWNER_PRIVATE_KEY to the deployer/minter key.`,
    )
  }
  if (DRY_RUN) {
    console.log(`\n[dry-run] would send setBundlerAllowed(${bundler.address}, true) from ${owner.address}`)
    return
  }
  if (ownerBalance === 0n) {
    throw new Error(`owner ${owner.address} has 0 ETH — fund it on Sepolia before sending the allowlist tx.`)
  }

  const wallet = createWalletClient({ account: owner, chain, transport: http(rpcUrl) })
  const hash = await wallet.writeContract({
    address: paymaster,
    abi: OxidePaymasterAbi,
    functionName: "setBundlerAllowed",
    args: [bundler.address, true],
  } as any)
  console.log(`\nsetBundlerAllowed tx ${hash}`)
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  const nowAllowed = await read("$allowedBundler", [bundler.address])
  console.log(`mined block=${receipt.blockNumber} status=${receipt.status} allowed=${nowAllowed}`)
  if (!nowAllowed) throw new Error("tx mined but bundler still not allowed — inspect the receipt")
  console.log("Bundler allowlisted.")
}

main().catch((err) => {
  console.error(`\nallowlist-bundler failed: ${err?.message ?? err}`)
  process.exit(1)
})
