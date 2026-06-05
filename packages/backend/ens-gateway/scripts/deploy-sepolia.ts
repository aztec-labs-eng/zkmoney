#!/usr/bin/env tsx
/**
 * L1 Deployment Script for ENS Resolver
 *
 * Deploys ObsidionStealthResolver (or reuses existing) and anchors it on an
 * ENS name, in one of two modes:
 *
 * 1. DNS-import mode (ENS_NAME set, e.g. ENS_NAME=staging.zk.money):
 *    Claims a DNSSEC-signed DNS name through the chain's ENS DNSRegistrar
 *    (`proveAndClaimWithResolver`) and sets the wildcard resolver directly
 *    on the claimed name — users resolve `alice.staging.zk.money`, no
 *    subdomain level. Works on Sepolia AND mainnet (CHAIN=sepolia|mainnet);
 *    this is the prod path. Requires:
 *      - the zone DNSSEC-signed end-to-end (root → TLD → zone; for delegated
 *        subzones like staging.zk.money, every delegation cut needs a DS in
 *        its parent — DNS infra lives on the dns-setup branch)
 *      - a TXT record `_ens.<ENS_NAME>` with value `a=<deployer address>`
 *        (the DNSRegistrar assigns ENS ownership to that address, and the
 *        claim tx must be sent from it)
 *
 * 2. Legacy .eth mode (ENS_LABEL set): registers a .eth name via
 *    commit-reveal and creates an ENS_SUBDOMAIN under it. Sepolia-only and
 *    frozen upstream for NEW names (ENSv2 migration deauthorized the
 *    controllers) — kept for re-runs against already-owned names
 *    (zkmon-dev.eth).
 *
 * Prerequisites:
 *   1. Build contracts: cd packages/l1-bridge && forge build
 *   2. Deploy L1 bridge: cd packages/l1-bridge && pnpm deploy:sepolia
 *   3. Create .env with required variables (see .env.example)
 *   4. Fund the deployer with ETH on the target chain
 *
 * Usage: pnpm deploy:sepolia
 */

import "dotenv/config"
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  namehash,
  labelhash,
  keccak256,
  encodePacked,
  toHex,
  zeroAddress,
  type Address,
  type PublicClient,
  type WalletClient,
  type Account,
  type Chain,
  type Transport,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { sepolia, mainnet } from "viem/chains"
import { DNSProver } from "@ensdomains/dnsprovejs"
import { writeFileSync, existsSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { randomBytes } from "crypto"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  Network,
} from "@obsidion/contracts"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

// Reuse from l1-bridge
import { loadArtifact } from "../../../l1-bridge/src/index.js"

// Reuse from local setup utils
import { CANONICAL_ENS_ADDRESS, ENSRegistryAbi } from "./local-ens-setup/ens-utils.js"
// Reuse the gateway's DNS wire-format encoder for the DNSRegistrar name arg
import { dnsEncodeName } from "../src/utils/dnsName.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// ── Chain config ─────────────────────────────────────────────────────────────
// The ENS registry (CANONICAL_ENS_ADDRESS) is the same on both chains.
// DNSRegistrar addresses from @ensdomains/ens-contracts deployments/<chain>/
// (v1.7.0); override with DNS_REGISTRAR_ADDRESS if ENS redeploys.
const CHAINS = {
  sepolia: {
    chain: sepolia,
    chainId: L1_CHAIN_ID.SEPOLIA,
    dnsRegistrar: "0x5a07C75Ae469Bf3ee2657B588e8E6ABAC6741b4f" as Address,
    explorer: "https://sepolia.etherscan.io",
  },
  mainnet: {
    chain: mainnet,
    chainId: L1_CHAIN_ID.MAINNET,
    dnsRegistrar: "0xB32cB5677a7C971689228EC835800432B339bA2B" as Address,
    explorer: "https://etherscan.io",
  },
} as const
type ChainName = keyof typeof CHAINS

// ── Sepolia ENS contract addresses (legacy .eth mode only) ──────────────────
// https://docs.ens.domains/learn/deployments
const ETH_REGISTRAR_CONTROLLER = "0xFED6a969AaA60E4961FCD3EBF1A2e8913ac65B72" as const

// Minimal ABI for the DNSRegistrar (DNS-import mode)
const DNSRegistrarAbi = [
  {
    name: "proveAndClaimWithResolver",
    type: "function",
    inputs: [
      { name: "name", type: "bytes" },
      {
        name: "input",
        type: "tuple[]",
        components: [
          { name: "rrset", type: "bytes" },
          { name: "sig", type: "bytes" },
        ],
      },
      { name: "resolver", type: "address" },
      { name: "addr", type: "address" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const

// Minimal ABI for the ETHRegistrarController (only functions we need)
const ETHRegistrarControllerAbi = [
  {
    name: "available",
    type: "function",
    inputs: [{ name: "name", type: "string" }],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
  },
  {
    name: "rentPrice",
    type: "function",
    inputs: [
      { name: "name", type: "string" },
      { name: "duration", type: "uint256" },
    ],
    outputs: [
      {
        name: "price",
        type: "tuple",
        components: [
          { name: "base", type: "uint256" },
          { name: "premium", type: "uint256" },
        ],
      },
    ],
    stateMutability: "view",
  },
  {
    name: "minCommitmentAge",
    type: "function",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
  {
    name: "makeCommitment",
    type: "function",
    inputs: [
      { name: "name", type: "string" },
      { name: "owner", type: "address" },
      { name: "duration", type: "uint256" },
      { name: "secret", type: "bytes32" },
      { name: "resolver", type: "address" },
      { name: "data", type: "bytes[]" },
      { name: "reverseRecord", type: "bool" },
      { name: "ownerControlledFuses", type: "uint16" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
    stateMutability: "pure",
  },
  {
    name: "commit",
    type: "function",
    inputs: [{ name: "commitment", type: "bytes32" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    name: "register",
    type: "function",
    inputs: [
      { name: "name", type: "string" },
      { name: "owner", type: "address" },
      { name: "duration", type: "uint256" },
      { name: "secret", type: "bytes32" },
      { name: "resolver", type: "address" },
      { name: "data", type: "bytes[]" },
      { name: "reverseRecord", type: "bool" },
      { name: "ownerControlledFuses", type: "uint16" },
    ],
    outputs: [],
    stateMutability: "payable",
  },
] as const

function header(title: string) {
  console.log("\n" + "=".repeat(60))
  console.log(`  ${title}`)
  console.log("=".repeat(60))
}

async function loadL1Addresses(): Promise<{ factory: Address; portal: Address; token: Address }> {
  const network = process.env.NETWORK ?? Network.TESTNET
  const registryUrl = process.env.ADDRESS_REGISTRY_URL
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network)
  const cs = ContractService.getInstance(
    storage,
    undefined,
    undefined,
    network,
    undefined,
    registryUrl,
  )
  const l1 = await cs.getL1Addresses()
  ContractService.resetInstance()

  if (!l1.factory || !l1.portal || !l1.token) {
    console.error("  ERROR: L1 bridge addresses not found in address registry.")
    process.exit(1)
  }

  return {
    factory: l1.factory as Address,
    portal: l1.portal as Address,
    token: l1.token as Address,
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * DNS-import claim: fetch the DNSSEC proof chain for `_ens.<name>` TXT over
 * DoH and submit it to the chain's DNSRegistrar. `proveAndClaimWithResolver`
 * verifies the chain against the root trust anchor on-chain, assigns ENS
 * ownership of <name> to the address in the TXT record (which must also be
 * msg.sender), and sets the resolver in the same tx.
 *
 * Idempotent: skips the claim when the deployer already owns the node, and
 * heals a resolver mismatch (e.g. after a resolver redeploy) with a plain
 * registry setResolver — no fresh proof needed once owned.
 */
async function claimDnsName(params: {
  publicClient: PublicClient
  walletClient: WalletClient<Transport, Chain, Account>
  deployer: Address
  name: string
  resolverAddress: Address
  dnsRegistrarAddress: Address
  dohUrl: string
  explorer: string
}): Promise<void> {
  const {
    publicClient,
    walletClient,
    deployer,
    name,
    resolverAddress,
    dnsRegistrarAddress,
    dohUrl,
    explorer,
  } = params
  const node = namehash(name)

  const owner = (await publicClient.readContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "owner",
    args: [node],
  })) as Address

  if (owner.toLowerCase() === deployer.toLowerCase()) {
    console.log(`  Already own ${name} in the ENS registry, skipping claim`)
    const currentResolver = (await publicClient.readContract({
      address: CANONICAL_ENS_ADDRESS,
      abi: ENSRegistryAbi,
      functionName: "resolver",
      args: [node],
    })) as Address
    if (currentResolver.toLowerCase() === resolverAddress.toLowerCase()) {
      console.log(`  Resolver already set: ${resolverAddress}`)
      return
    }
    console.log(`  Updating resolver ${currentResolver} → ${resolverAddress}...`)
    const setResolverHash = await walletClient.writeContract({
      address: CANONICAL_ENS_ADDRESS,
      abi: ENSRegistryAbi,
      functionName: "setResolver",
      args: [node, resolverAddress],
    })
    await publicClient.waitForTransactionReceipt({ hash: setResolverHash })
    console.log(`  Resolver updated: ${setResolverHash}`)
    return
  }

  const proofName = `_ens.${name}`
  console.log(`  Fetching DNSSEC proof chain for ${proofName} TXT via ${dohUrl}...`)

  let result: Awaited<ReturnType<DNSProver["queryWithProof"]>>
  try {
    result = await DNSProver.create(dohUrl).queryWithProof("TXT", proofName)
  } catch (err) {
    console.error(`  ERROR: could not build a DNSSEC proof for ${proofName}.`)
    console.error("  Checklist:")
    console.error(`    - TXT record exists:  dig ${proofName} TXT +short`)
    console.error("    - zone validates end-to-end (signed + DS at EVERY delegation cut")
    console.error(`      up to the root):    https://dnsviz.net/d/${name}/dnssec/`)
    throw err
  }
  if (!result.answer) {
    console.error(`  ERROR: no signed TXT answer for ${proofName}`)
    process.exit(1)
  }

  // Sanity-check the TXT payload before paying for the on-chain proof: the
  // registrar assigns ownership to (and requires the tx from) `a=<address>`.
  const txtValues = result.answer.records.flatMap((record) => {
    if (!record) return []
    const data: unknown = record.data
    return (Array.isArray(data) ? data : [data]).map((d) => String(d))
  })
  const expected = `a=${deployer}`.toLowerCase()
  if (!txtValues.some((t) => t.trim().toLowerCase() === expected)) {
    console.error(`  ERROR: ${proofName} TXT does not authorize the deployer.`)
    console.error(`    found:    ${JSON.stringify(txtValues)}`)
    console.error(`    expected: ${expected}`)
    process.exit(1)
  }

  // Oracle input format (RFC 4034 §3.1.8.1 signed-data form): per RRset,
  // RRSIG_RDATA (sans signature) || canonical RRset wire, plus the detached
  // signature. toWire(true) produces exactly that.
  const rrsets = [...result.proofs, result.answer].map((set) => ({
    rrset: toHex(set.toWire(true)),
    sig: toHex(set.signature.data.signature),
  }))
  console.log(`  Proof chain: ${rrsets.length} signed RRsets (root → ${proofName})`)

  // addr arg stays zero: address resolution is wildcard CCIP-Read; the
  // stealth resolver has no setAddr and a non-zero addr would revert.
  console.log(`  Submitting proveAndClaimWithResolver to DNSRegistrar ${dnsRegistrarAddress}...`)
  const claimHash = await walletClient.writeContract({
    address: dnsRegistrarAddress,
    abi: DNSRegistrarAbi,
    functionName: "proveAndClaimWithResolver",
    args: [dnsEncodeName(name), rrsets, resolverAddress, zeroAddress],
  })
  const receipt = await publicClient.waitForTransactionReceipt({ hash: claimHash })
  console.log(`  Claimed ${name} (gas: ${receipt.gasUsed})`)
  console.log(`  ${explorer}/tx/${claimHash}`)
}

async function main() {
  console.log("\n" + "=".repeat(60))
  console.log("  ENS Resolver — L1 Deployment")
  console.log("=".repeat(60))

  // ── Phase 0: Validate config ──────────────────────────────────────────────

  header("Phase 0: Config Validation")

  const chainName = (process.env.CHAIN ?? "sepolia") as ChainName
  if (!(chainName in CHAINS)) {
    console.error(`  ERROR: CHAIN must be one of: ${Object.keys(CHAINS).join(", ")}`)
    process.exit(1)
  }
  const chainCfg = CHAINS[chainName]

  const rpcUrl = process.env.SEPOLIA_RPC_URL
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY as `0x${string}` | undefined
  const signerKey = process.env.GATEWAY_SIGNER_PRIVATE_KEY as `0x${string}` | undefined
  // KMS mode: the gateway signer key never leaves the HSM, so callers pass
  // the derived ADDRESS instead of a private key. The script only ever needs
  // the address — it goes into the OffchainResolver constructor; nothing
  // here signs with the gateway key. Takes precedence over the raw key.
  const signerAddressEnv = process.env.GATEWAY_SIGNER_ADDRESS as Address | undefined
  const gatewayUrl = process.env.GATEWAY_URL
  const maxResponseAge = BigInt(process.env.MAX_RESPONSE_AGE ?? "300")
  // DNS-import mode: full DNSSEC-signed DNS name to claim (e.g. staging.zk.money).
  // Takes precedence over the legacy ENS_LABEL .eth path.
  const ensName = process.env.ENS_NAME
  const dohUrl = process.env.DOH_URL ?? "https://cloudflare-dns.com/dns-query"
  const dnsRegistrarAddress = (process.env.DNS_REGISTRAR_ADDRESS ??
    chainCfg.dnsRegistrar) as Address
  const ensLabel = process.env.ENS_LABEL
  const ensSubdomain = process.env.ENS_SUBDOMAIN ?? "kz"
  const registrationDuration = BigInt(process.env.REGISTRATION_DURATION ?? "31536000") // 1 year
  const existingResolverAddress = process.env.RESOLVER_ADDRESS as Address | undefined

  if (!rpcUrl) {
    console.error("  ERROR: SEPOLIA_RPC_URL not set in .env")
    process.exit(1)
  }
  if (!deployerKey) {
    console.error("  ERROR: DEPLOYER_PRIVATE_KEY not set in .env")
    process.exit(1)
  }
  if (signerAddressEnv && !/^0x[0-9a-fA-F]{40}$/.test(signerAddressEnv)) {
    console.error(`  ERROR: GATEWAY_SIGNER_ADDRESS is not a valid address: ${signerAddressEnv}`)
    process.exit(1)
  }
  if (!signerAddressEnv && !signerKey) {
    console.error(
      "  ERROR: set GATEWAY_SIGNER_ADDRESS (KMS-backed signer) or GATEWAY_SIGNER_PRIVATE_KEY (raw key)",
    )
    process.exit(1)
  }
  if (!gatewayUrl) {
    console.error("  ERROR: GATEWAY_URL not set in .env")
    console.error("  Example: https://your-gateway.example.com/{sender}/{data}")
    process.exit(1)
  }
  if (!ensName && !ensLabel) {
    console.error("  ERROR: set ENS_NAME (DNS-import mode) or ENS_LABEL (legacy .eth mode) in .env")
    console.error("  Example: ENS_NAME=staging.zk.money  (claims via DNSRegistrar)")
    console.error('  Example: ENS_LABEL=obsi             (registers "obsi.eth")')
    process.exit(1)
  }
  if (!ensName && chainName !== "sepolia") {
    console.error("  ERROR: legacy .eth mode is Sepolia-only; mainnet requires ENS_NAME")
    process.exit(1)
  }

  const l1Addresses = await loadL1Addresses()

  // DNS-import mode sets the wildcard resolver directly on the claimed name
  // (no subdomain level) — users resolve alice.<ENS_NAME>.
  const fullDomain = ensName ?? `${ensLabel}.eth`
  const resolverDomain = ensName ?? `${ensSubdomain}.${fullDomain}`

  console.log(`  Chain:       ${chainName}`)
  console.log(
    `  Mode:        ${ensName ? "DNS import (DNSRegistrar)" : "legacy .eth commit-reveal"}`,
  )
  console.log(`  RPC URL:     ${rpcUrl}`)
  console.log(`  Gateway:     ${gatewayUrl}`)
  console.log(`  ENS name:    ${fullDomain}`)
  console.log(`  Resolver on: ${resolverDomain}`)
  console.log(`  Factory:     ${l1Addresses.factory}`)
  console.log(`  Portal:      ${l1Addresses.portal}`)
  console.log(`  Token:       ${l1Addresses.token}`)
  if (existingResolverAddress) {
    console.log(`  Resolver:    ${existingResolverAddress} (reusing existing)`)
  }
  console.log("  Config OK")

  // ── Phase 1: Create clients ───────────────────────────────────────────────

  header(`Phase 1: Connect to ${chainName}`)

  const deployerAccount = privateKeyToAccount(deployerKey)
  const signerAddress: Address = signerAddressEnv ?? privateKeyToAccount(signerKey!).address
  console.log(
    `  Signer source: ${
      signerAddressEnv ? "GATEWAY_SIGNER_ADDRESS (KMS)" : "GATEWAY_SIGNER_PRIVATE_KEY"
    }`,
  )

  const publicClient = createPublicClient({
    chain: chainCfg.chain,
    transport: http(rpcUrl),
  })
  const walletClient = createWalletClient({
    account: deployerAccount,
    chain: chainCfg.chain,
    transport: http(rpcUrl),
  })

  const chainId = await publicClient.getChainId()
  if (chainId !== chainCfg.chainId) {
    console.error(
      `  ERROR: Expected ${chainName} (chain ${chainCfg.chainId}), got chain ${chainId}`,
    )
    process.exit(1)
  }
  console.log(`  Chain ID:  ${chainId} (${chainName})`)
  console.log(`  Deployer:  ${deployerAccount.address}`)
  console.log(`  Signer:    ${signerAddress}`)

  // ── Phase 2: Check balance ────────────────────────────────────────────────

  header("Phase 2: Balance Check")

  const balance = await publicClient.getBalance({ address: deployerAccount.address })
  console.log(`  Balance: ${formatEther(balance)} ETH`)

  if (balance < 50000000000000000n) {
    console.error("  WARNING: Balance is low (< 0.05 ETH). Deployment may fail.")
    console.error("  Get Sepolia ETH from:")
    console.error("    https://www.alchemy.com/faucets/ethereum-sepolia")
    console.error("    https://faucets.chain.link/sepolia")
  }

  // ── Phase 3: Deploy or reuse resolver ─────────────────────────────────────

  header("Phase 3: ObsidionStealthResolver")

  let resolverAddress: Address

  if (existingResolverAddress) {
    resolverAddress = existingResolverAddress
    console.log(`  Reusing existing resolver: ${resolverAddress}`)
  } else {
    const resolverArtifact = loadArtifact("ObsidionStealthResolver")

    const resolverHash = await walletClient.deployContract({
      abi: resolverArtifact.abi,
      bytecode: resolverArtifact.bytecode,
      args: [signerAddress, [gatewayUrl], maxResponseAge],
    })
    console.log(`  Deploy tx: ${resolverHash}`)
    console.log("  Waiting for confirmation...")

    const resolverReceipt = await publicClient.waitForTransactionReceipt({ hash: resolverHash })
    resolverAddress = resolverReceipt.contractAddress!
    console.log(`  Resolver deployed at: ${resolverAddress}`)
  }
  console.log(`  Etherscan: ${chainCfg.explorer}/address/${resolverAddress}`)

  if (ensName) {
    // ── Phase 4 (DNS-import): prove & claim via DNSRegistrar ─────────────────

    header("Phase 4: Claim DNS Name via DNSRegistrar (DNSSEC import)")

    await claimDnsName({
      publicClient,
      walletClient,
      deployer: deployerAccount.address,
      name: ensName,
      resolverAddress,
      dnsRegistrarAddress,
      dohUrl,
      explorer: chainCfg.explorer,
    })
  } else {
    // Legacy .eth path — hoisted helpers declared below. Sepolia-only.
    await registerEthNameLegacy()
    await setupSubdomainLegacy()
  }

  // ── Phase 4 (legacy .eth): register via commit-reveal ─────────────────────

  async function registerEthNameLegacy() {
    // Mode dispatch guarantees this; the throw narrows ensLabel for TS.
    if (!ensLabel) throw new Error("ENS_LABEL not set")

    header("Phase 4: Register ENS .eth Name")

    // Check if deployer already owns this name
    const ethDomainNode = namehash(fullDomain)
    const existingOwner = (await publicClient.readContract({
      address: CANONICAL_ENS_ADDRESS,
      abi: ENSRegistryAbi,
      functionName: "owner",
      args: [ethDomainNode],
    })) as Address

    if (existingOwner.toLowerCase() === deployerAccount.address.toLowerCase()) {
      console.log(`  Already own ${fullDomain}, skipping registration`)
    } else {
      // Check availability
      const isAvailable = await publicClient.readContract({
        address: ETH_REGISTRAR_CONTROLLER,
        abi: ETHRegistrarControllerAbi,
        functionName: "available",
        args: [ensLabel],
      })

      if (!isAvailable) {
        console.error(`  ERROR: "${fullDomain}" is not available for registration`)
        process.exit(1)
      }
      console.log(`  "${fullDomain}" is available`)

      // Get rent price
      const price = (await publicClient.readContract({
        address: ETH_REGISTRAR_CONTROLLER,
        abi: ETHRegistrarControllerAbi,
        functionName: "rentPrice",
        args: [ensLabel, registrationDuration],
      })) as { base: bigint; premium: bigint }

      const totalPrice = price.base + price.premium
      const priceWithBuffer = (totalPrice * 120n) / 100n // 20% buffer
      console.log(
        `  Rent price: ${formatEther(totalPrice)} ETH (for ${
          Number(registrationDuration) / 86400
        } days)`,
      )

      // Get min commitment age
      const minCommitmentAge = (await publicClient.readContract({
        address: ETH_REGISTRAR_CONTROLLER,
        abi: ETHRegistrarControllerAbi,
        functionName: "minCommitmentAge",
      })) as bigint
      console.log(`  Min commitment age: ${minCommitmentAge}s`)

      // Generate random secret
      const secret = `0x${randomBytes(32).toString("hex")}` as `0x${string}`

      // Step 1: Make commitment
      console.log("\n  Step 1/3: Submitting commitment...")
      const commitment = await publicClient.readContract({
        address: ETH_REGISTRAR_CONTROLLER,
        abi: ETHRegistrarControllerAbi,
        functionName: "makeCommitment",
        args: [
          ensLabel,
          deployerAccount.address,
          registrationDuration,
          secret,
          "0x0000000000000000000000000000000000000000" as Address, // no resolver in registration (set later via registry)
          [],
          false,
          0,
        ],
      })

      const commitHash = await walletClient.writeContract({
        address: ETH_REGISTRAR_CONTROLLER,
        abi: ETHRegistrarControllerAbi,
        functionName: "commit",
        args: [commitment],
      })
      const commitReceipt = await publicClient.waitForTransactionReceipt({ hash: commitHash })
      console.log(`  Commitment submitted: ${commitHash}`)

      // Poll chain time, not wall-clock — register's CommitmentTooNew check
      // is against block.timestamp and races block-production lag otherwise.
      const commitBlock = await publicClient.getBlock({ blockHash: commitReceipt.blockHash })
      const earliestRegisterTs = Number(commitBlock.timestamp) + Number(minCommitmentAge) + 5
      console.log(
        `\n  Step 2/3: Waiting for chain time ≥ ${earliestRegisterTs} ` +
          `(commit block ts: ${commitBlock.timestamp}, minCommitmentAge: ${minCommitmentAge}s)...`,
      )
      while (true) {
        const latestBlock = await publicClient.getBlock({ blockTag: "latest" })
        const remaining = earliestRegisterTs - Number(latestBlock.timestamp)
        if (remaining <= 0) {
          console.log(`    Chain time reached (block ts: ${latestBlock.timestamp}).`)
          break
        }
        console.log(`    ${remaining}s remaining (chain time)...`)
        await sleep(Math.min(10000, Math.max(remaining, 1) * 1000))
      }

      // Step 3: Register
      console.log(`\n  Step 3/3: Registering ${fullDomain}...`)
      const registerHash = await walletClient.writeContract({
        address: ETH_REGISTRAR_CONTROLLER,
        abi: ETHRegistrarControllerAbi,
        functionName: "register",
        args: [
          ensLabel,
          deployerAccount.address,
          registrationDuration,
          secret,
          "0x0000000000000000000000000000000000000000" as Address,
          [],
          false,
          0,
        ],
        value: priceWithBuffer,
      })
      await publicClient.waitForTransactionReceipt({ hash: registerHash })
      console.log(`  Registered: ${fullDomain}`)
      console.log(`  Tx: ${registerHash}`)
    }
  }

  // ── Phase 5 (legacy .eth): subdomain + resolver ────────────────────────────
  // DNS-import mode has no Phase 5: proveAndClaimWithResolver already set the
  // wildcard resolver directly on the claimed name; there is no subdomain
  // level. The verification below covers both modes.

  async function setupSubdomainLegacy() {
    header("Phase 5: Configure ENS Name Hierarchy")

    // The ETHRegistrarController wraps names in the NameWrapper on Sepolia.
    // We need to check if the NameWrapper owns the name in the registry,
    // and if so, use the NameWrapper to create subdomains.
    // For simplicity, first check if we can setSubnodeOwner directly on the registry.

    const parentNode = namehash(fullDomain)
    const subLabel = labelhash(ensSubdomain)

    // Check current owner in registry
    const registryOwner = (await publicClient.readContract({
      address: CANONICAL_ENS_ADDRESS,
      abi: ENSRegistryAbi,
      functionName: "owner",
      args: [parentNode],
    })) as Address

    console.log(`  Registry owner of ${fullDomain}: ${registryOwner}`)

    // If the NameWrapper owns it, we need to use the NameWrapper to set subnodes
    // The Sepolia NameWrapper address
    const NAME_WRAPPER = "0x0635513f179D50A207757E05759CbD106d7dFcE8" as const

    if (registryOwner.toLowerCase() === NAME_WRAPPER.toLowerCase()) {
      console.log(`  Name is wrapped — using NameWrapper for subdomain`)

      // Minimal NameWrapper ABI for setSubnodeOwner
      const NameWrapperAbi = [
        {
          name: "setSubnodeOwner",
          type: "function",
          inputs: [
            { name: "parentNode", type: "bytes32" },
            { name: "label", type: "string" },
            { name: "owner", type: "address" },
            { name: "fuses", type: "uint32" },
            { name: "expiry", type: "uint64" },
          ],
          outputs: [{ name: "node", type: "bytes32" }],
          stateMutability: "nonpayable",
        },
        {
          name: "setResolver",
          type: "function",
          inputs: [
            { name: "node", type: "bytes32" },
            { name: "resolver", type: "address" },
          ],
          outputs: [],
          stateMutability: "nonpayable",
        },
      ] as const

      // Create subdomain via NameWrapper
      console.log(`  Creating ${resolverDomain}...`)
      const subdomainHash = await walletClient.writeContract({
        address: NAME_WRAPPER,
        abi: NameWrapperAbi,
        functionName: "setSubnodeOwner",
        args: [
          parentNode,
          ensSubdomain,
          deployerAccount.address,
          0, // no fuses
          BigInt(Math.floor(Date.now() / 1000) + Number(registrationDuration)),
        ],
      })
      await publicClient.waitForTransactionReceipt({ hash: subdomainHash })
      console.log(`  Subdomain created: ${resolverDomain}`)

      // Set resolver via NameWrapper
      const resolverDomainNode = namehash(resolverDomain)
      console.log(`  Setting resolver on ${resolverDomain}...`)
      const setResolverHash = await walletClient.writeContract({
        address: NAME_WRAPPER,
        abi: NameWrapperAbi,
        functionName: "setResolver",
        args: [resolverDomainNode, resolverAddress],
      })
      await publicClient.waitForTransactionReceipt({ hash: setResolverHash })
    } else {
      // Direct registry control
      console.log(`  Creating ${resolverDomain} via registry...`)
      const subdomainHash = await walletClient.writeContract({
        address: CANONICAL_ENS_ADDRESS,
        abi: ENSRegistryAbi,
        functionName: "setSubnodeOwner",
        args: [parentNode, subLabel, deployerAccount.address],
        account: deployerAccount,
        chain: sepolia,
      })
      await publicClient.waitForTransactionReceipt({ hash: subdomainHash })
      console.log(`  Subdomain created: ${resolverDomain}`)

      const resolverDomainNode = namehash(resolverDomain)
      console.log(`  Setting resolver on ${resolverDomain}...`)
      const setResolverHash = await walletClient.writeContract({
        address: CANONICAL_ENS_ADDRESS,
        abi: ENSRegistryAbi,
        functionName: "setResolver",
        args: [resolverDomainNode, resolverAddress],
        account: deployerAccount,
        chain: sepolia,
      })
      await publicClient.waitForTransactionReceipt({ hash: setResolverHash })
    }
  }

  // Verify resolver is set
  const resolverDomainNode = namehash(resolverDomain)
  const resolverResult = (await publicClient.readContract({
    address: CANONICAL_ENS_ADDRESS,
    abi: ENSRegistryAbi,
    functionName: "resolver",
    args: [resolverDomainNode],
  })) as Address

  if (resolverResult.toLowerCase() !== resolverAddress.toLowerCase()) {
    // If NameWrapper is involved, the resolver might be set on the wrapper level
    // Check if it's at least non-zero
    if (resolverResult === "0x0000000000000000000000000000000000000000") {
      console.error(`  WARNING: Resolver not set on registry level. May be set via NameWrapper.`)
    } else {
      console.error(
        `  WARNING: Resolver mismatch. Expected: ${resolverAddress}, Got: ${resolverResult}`,
      )
    }
  } else {
    console.log(`  Resolver verified on ${resolverDomain}: ${resolverAddress}`)
  }

  // ── Phase 6: Save deployment ──────────────────────────────────────────────

  header("Phase 6: Save Deployment")

  const output = {
    network: chainName,
    chainId: chainCfg.chainId,
    mode: ensName ? "dns-import" : "eth-commit-reveal",
    deployer: deployerAccount.address,
    timestamp: new Date().toISOString(),
    contracts: {
      resolver: resolverAddress,
      mockERC20: l1Addresses.token,
      tokenPortal: l1Addresses.portal,
      stealthDepositFactory: l1Addresses.factory,
    },
    ens: {
      domain: fullDomain,
      resolverDomain,
      resolverAddress,
    },
    gateway: {
      signerAddress: signerAddress,
      url: gatewayUrl,
    },
  }

  const outputPath = join(__dirname, "sepolia-ens-deployment.json")
  writeFileSync(outputPath, JSON.stringify(output, null, 2) + "\n")
  console.log(`  Written to: ${outputPath}`)

  // ── Summary ───────────────────────────────────────────────────────────────

  console.log("\n")
  console.log("============================================")
  console.log(`  ENS Deployment Complete (${chainName})`)
  console.log("============================================")
  console.log("")
  console.log("Contracts:")
  console.log(`  ObsidionStealthResolver: ${resolverAddress}`)
  console.log("")
  console.log("ENS:")
  console.log(`  Domain:    ${fullDomain}`)
  console.log(`  Resolver:  ${resolverDomain} → ${resolverAddress}`)
  console.log(`  Wildcard:  *.${resolverDomain} resolved via CCIP-Read`)
  console.log("")
  console.log("Gateway:")
  console.log(`  Signer:    ${signerAddress}`)
  console.log(`  URL:       ${gatewayUrl}`)
  console.log("")
  console.log("L1 Bridge:")
  console.log(`  MockERC20:             ${l1Addresses.token}`)
  console.log(`  TEEPortal:             ${l1Addresses.portal}`)
  console.log(`  StealthDepositFactory: ${l1Addresses.factory}`)
  console.log("")
  console.log(`Etherscan: ${chainCfg.explorer}/address/${resolverAddress}`)
  console.log("")
}

main().catch((error) => {
  console.error("\nDeployment failed:", error)
  process.exit(1)
})
