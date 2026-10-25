#!/usr/bin/env tsx
/**
 * Bridge Fee Juice Script
 *
 * Bridges fee juice from L1 to a specific L2 address and claims it using the admin account.
 * Uses Aztec's Sponsored FPC to pay for the L2 claim transaction.
 *
 * Usage:
 *   pnpm bridge:fee-juice --recipient 0x15b7... --amount 10000 --network testnet
 *
 * Required:
 *   --recipient <address>          L2 address to receive fee juice
 *   --sponsoredFpcAddress <addr>   Aztec's Sponsored FPC address (for claim tx fee), or
 *   --passwordFpcAddress <addr>    our PasswordFPC (for claim tx fee; needs FPC_PASSWORD env)
 *
 * Optional:
 *   --amount <number>              Amount in whole fee juice units (default: 1000)
 *   --network <network>            sandbox, testnet, or mainnet (default: testnet)
 *   --adminSecretKey <key>         Admin secret key (or ADMIN_SECRET_KEY env)
 *   --l1PrivateKey <key>           L1 private key (or L1_PRIVATE_KEY env)
 *   --l1RpcUrl <url>               L1 RPC URL (default: Sepolia public RPC)
 *   --nodeUrl <url>                Aztec node URL (default per network)
 *   --timeout <seconds>            Bridge timeout (default: 600)
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY               Admin account secret key
 *   L1_PRIVATE_KEY                 L1 wallet private key for bridging
 *   L1_MNEMONIC                    L1 wallet mnemonic (fallback if no private key)
 *   FPC_PASSWORD                   PasswordFPC password (with --passwordFpcAddress)
 */

import { parseArgs } from "node:util"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  TESTNET_NODE_URL,
  AZTEC_NODE_URL,
  AZTEC_NODE_API_KEY,
  L1_RPC_URL,
  L1_CHAIN_ID,
  Network,
  createNode,
  DEFAULT_CONTRACTS,
  getHardcodedArtifact,
  PasswordFPCPaymentMethod,
} from "@obsidion/sdk"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { assertFpcPassword } from "@obsidion/service-runtime/secrets/assertFpcPassword"
import { FeeJuiceBridgeHandler } from "../src/fpc/FeeJuiceBridgeHandler.js"
import { FPCDeployer } from "../src/fpc/FPCDeployer.js"
import { getDeployAdminAccount, ObsidionWalletBackend } from "@obsidion/sdk/backend"
import dotenv from "dotenv"
dotenv.config()

const { values } = parseArgs({
  options: {
    recipient: { type: "string" },
    amount: { type: "string", default: "1000" },
    network: { type: "string", short: "n", default: Network.TESTNET },
    adminSecretKey: { type: "string" },
    l1PrivateKey: { type: "string" },
    l1Mnemonic: { type: "string" },
    l1RpcUrl: { type: "string" },
    timeout: { type: "string", default: "600" },
    sponsoredFpcAddress: { type: "string" },
    passwordFpcAddress: { type: "string" },
    nodeUrl: { type: "string" },
    claimOnly: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: false,
  allowPositionals: false,
})

if (values.help) {
  console.log(`
Bridge Fee Juice Script

Usage:
  pnpm bridge:fee-juice [options]

Required:
  --recipient <address>          L2 address to receive fee juice
  --sponsoredFpcAddress <addr>   Aztec's Sponsored FPC address (for claim tx fee), or
  --passwordFpcAddress <addr>    our PasswordFPC (for claim tx fee; needs FPC_PASSWORD env)

Options:
  --amount <number>              Amount in whole fee juice units (default: 1000)
  -n, --network <network>        sandbox, testnet, or mainnet (default: testnet)
  --adminSecretKey <key>         Admin secret key (or ADMIN_SECRET_KEY env)
  --l1PrivateKey <key>           L1 private key (or L1_PRIVATE_KEY env)
  --l1Mnemonic <mnemonic>        L1 mnemonic (or L1_MNEMONIC env, fallback)
  --l1RpcUrl <url>               L1 RPC URL
  --nodeUrl <url>                Aztec node URL (default per network)
  --timeout <seconds>            Bridge timeout (default: 600)
  -h, --help                     Show this help message

Examples:
  # Bridge 10k fee juice to our FPC on testnet
  ADMIN_SECRET_KEY=0x... L1_PRIVATE_KEY=0x... pnpm bridge:fee-juice \\
    --recipient 0x15b7... \\
    --sponsoredFpcAddress 0x1308... \\
    --amount 10000 \\
    --network testnet
`)
  process.exit(0)
}

async function main() {
  // Validate required args
  if (!values.recipient) {
    console.error("❌ --recipient is required")
    process.exit(1)
  }
  if (
    !values.sponsoredFpcAddress &&
    !values.passwordFpcAddress &&
    values.network !== Network.SANDBOX
  ) {
    console.error(
      "❌ --sponsoredFpcAddress or --passwordFpcAddress is required (pays the claim tx fee)",
    )
    process.exit(1)
  }

  const adminSecretKeyStr = values.adminSecretKey || process.env.ADMIN_SECRET_KEY
  if (!adminSecretKeyStr) {
    console.error("❌ --adminSecretKey or ADMIN_SECRET_KEY env is required")
    process.exit(1)
  }

  const rawL1PrivateKey = values.l1PrivateKey || process.env.L1_PRIVATE_KEY
  const l1PrivateKey =
    rawL1PrivateKey && !rawL1PrivateKey.startsWith("0x") ? `0x${rawL1PrivateKey}` : rawL1PrivateKey
  const l1Mnemonic = values.l1Mnemonic || process.env.L1_MNEMONIC
  if (!l1PrivateKey && !l1Mnemonic) {
    console.error("❌ --l1PrivateKey / L1_PRIVATE_KEY or --l1Mnemonic / L1_MNEMONIC is required")
    process.exit(1)
  }

  const network = values.network as Network.SANDBOX | Network.TESTNET | Network.MAINNET
  const isSandbox = network === Network.SANDBOX
  const recipient = AztecAddress.fromStringUnsafe(values.recipient)
  const amount = BigInt(values.amount!) * 10n ** 18n
  const timeout = parseInt(values.timeout!)
  const sponsoredFpcAddress = values.sponsoredFpcAddress

  const isMainnet = network === Network.MAINNET
  // Mainnet has no bundled Aztec node URL — it must come from env for this dev/ops script.
  const nodeUrl =
    (values.nodeUrl as string | undefined) ||
    (isSandbox ? AZTEC_NODE_URL : isMainnet ? process.env.NODE_URL_MAINNET || "" : TESTNET_NODE_URL)
  const l1RpcUrl =
    values.l1RpcUrl ||
    process.env.L1_RPC_URL ||
    (isSandbox ? L1_RPC_URL.LOCAL : isMainnet ? L1_RPC_URL.MAINNET : L1_RPC_URL.SEPOLIA)
  const l1ChainId = isSandbox
    ? L1_CHAIN_ID.LOCAL
    : isMainnet
    ? L1_CHAIN_ID.MAINNET
    : L1_CHAIN_ID.SEPOLIA

  if (isMainnet && !nodeUrl) {
    console.error(
      "❌ --network mainnet requires NODE_URL_MAINNET (no default node URL for mainnet)",
    )
    process.exit(1)
  }

  console.log("\n🌉 Fee Juice Bridge Script")
  console.log("─".repeat(50))
  console.log(`  Network:     ${network}`)
  console.log(`  Recipient:   ${recipient.toString()}`)
  console.log(`  Amount:      ${values.amount} fee juice (${amount} wei)`)
  console.log(`  Node URL:    ${nodeUrl}`)
  console.log(`  L1 RPC:      ${l1RpcUrl}`)
  console.log(`  Timeout:     ${timeout}s`)
  console.log(`  Claim payer: ${values.passwordFpcAddress ?? sponsoredFpcAddress}`)
  console.log()

  // 1. Initialize wallet
  console.log("📡 Connecting to Aztec node...")
  const node = createNode(nodeUrl, AZTEC_NODE_API_KEY)
  const proverEnabled = !isSandbox
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })
  console.log(`   Prover: ${proverEnabled ? "enabled" : "disabled"}`)

  // 2. Recover admin account (registers with PXE)
  console.log("👤 Loading admin account...")
  const adminSecret = Fr.fromString(adminSecretKeyStr)
  const adminAccount = await getDeployAdminAccount(wallet, adminSecret)
  const adminAddress = adminAccount.getAddress()
  console.log(`   Admin: ${adminAddress.toString()}`)

  // 3. Create L1 client
  console.log("🔗 Connecting to L1...")
  const l1Client = l1PrivateKey
    ? FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
        l1PrivateKey as `0x${string}`,
        l1RpcUrl,
        l1ChainId,
      )
    : FeeJuiceBridgeHandler.createL1ClientFromMnemonic(l1Mnemonic!, 0, l1RpcUrl, l1ChainId)

  // 4. Create bridge handler
  const bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId)

  // 5. Log current balances
  const l1Balance = await bridgeHandler.getL1Balance()
  console.log(`   L1 fee juice balance: ${l1Balance}`)

  const currentL2Balance = await bridgeHandler.getL2Balance(recipient, adminAddress)
  console.log(`   L2 fee juice balance (recipient): ${currentL2Balance}`)

  let currentL1 = l1Balance
  if (currentL1 < amount) {
    console.log(`\n🪙 Insufficient L1 balance: have ${currentL1}, need ${amount}`)
    let mintCount = 0
    while (currentL1 < amount) {
      mintCount++
      console.log(`   Mint #${mintCount}...`)
      await bridgeHandler.mintOnL1()
      currentL1 = await bridgeHandler.getL1Balance()
      console.log(`   L1 balance: ${currentL1}`)
    }
    console.log(`   ✅ Ready to bridge (${mintCount} mints, balance: ${currentL1})`)
  }

  // 6. Register the FPC that pays the claim tx.
  console.log("\n🔧 Registering the claim fee payer...")
  let aztecFeePaymentMethod
  if (values.passwordFpcAddress) {
    const password = assertFpcPassword()
    const address = AztecAddress.fromStringUnsafe(String(values.passwordFpcAddress))
    const instance = await node.getContract(address)
    if (!instance) throw new Error(`no PasswordFPC deployed at ${address.toString()}`)
    await wallet.registerContract(
      instance,
      await getHardcodedArtifact(DEFAULT_CONTRACTS.passwordFPC),
    )
    // Same settings `claim` declares, so the FPC's max-fee check sees what is sent.
    const gasSettings = GasSettings.fallback({
      maxFeesPerGas: await node.getCurrentMinFees(),
      gasLimits: Gas.from((await node.getNodeInfo()).txsLimits.gas),
    })
    aztecFeePaymentMethod = new PasswordFPCPaymentMethod(password, address, gasSettings)
  } else {
    // Sandbox uses the canonical salt-derived SponsoredFPC; passing an address would select the testnet artifact.
    aztecFeePaymentMethod = await new FPCDeployer(wallet).registerAndGetExistingSponsoredFPC(
      isSandbox ? undefined : sponsoredFpcAddress,
    )
  }
  console.log("   ✅ Claim fee payer registered")

  // 7. Bridge from L1 to L2 (or use saved bridge result for claim-only mode)
  let bridgeResult
  if (values.claimOnly) {
    console.log("\n📋 Claim-only mode — using saved bridge result")
    const saved = JSON.parse(values.claimOnly)
    bridgeResult = {
      claimAmount: BigInt(saved.claimAmount),
      claimSecret: Fr.fromString(saved.claimSecret),
      messageHash: saved.messageHash,
      messageLeafIndex: BigInt(saved.messageLeafIndex),
    }
    console.log(`   claimAmount: ${bridgeResult.claimAmount}`)
    console.log(`   messageHash: ${bridgeResult.messageHash}`)
  } else {
    console.log(`\n💰 Bridging ${values.amount} fee juice to L2...`)
    bridgeResult = await bridgeHandler.bridge(
      amount,
      recipient,
      isSandbox, // mint = true for sandbox only
      timeout,
      isSandbox ? adminAccount : undefined, // account for advancing blocks (sandbox)
    )
    console.log(`   ✅ Bridge complete`)
    console.log(`   ⚠️  SAVE THIS — needed to retry claim if it fails:`)
    console.log(
      `   bridgeResult=${JSON.stringify({
        claimAmount: bridgeResult.claimAmount.toString(),
        claimSecret: bridgeResult.claimSecret.toString(),
        messageHash: bridgeResult.messageHash,
        messageLeafIndex: bridgeResult.messageLeafIndex.toString(),
      })}`,
    )
  }

  // 8. Claim fee juice on L2
  console.log("\n📥 Claiming fee juice on L2...")
  await bridgeHandler.claim(bridgeResult, recipient, adminAddress, false, aztecFeePaymentMethod)
  console.log("   ✅ Claimed")

  // 9. Final balance
  const finalL2Balance = await bridgeHandler.getL2Balance(recipient, adminAddress)
  console.log(`\n✅ Done!`)
  console.log(`   L2 fee juice balance: ${currentL2Balance} → ${finalL2Balance}`)
  console.log(`   Increase: +${finalL2Balance - currentL2Balance}`)
}

main().catch((error) => {
  console.error("\n❌ Bridge failed:", error.message || error)
  process.exit(1)
})
