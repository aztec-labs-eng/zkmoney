#!/usr/bin/env tsx
/**
 * Bridge Fee Juice Script
 *
 * Bridges fee juice from L1 to a specific L2 address and claims it using the admin account.
 *
 * Who pays the L2 claim tx — `--claimPayer`:
 *   self          the claim IS the fee: one minimal admin tx pays via
 *                 FeeJuicePaymentMethodWithClaim, consuming the bridge message in fee setup
 *                 and crediting the admin with the remainder. Works with zero FPCs (the
 *                 mainnet bootstrap break-glass); requires the recipient to be the deployed
 *                 admin. Default when no --sponsoredFpcAddress is given.
 *   admin         admin pays from its own fee-juice balance. The mode for replaying a
 *                 --claimOnly blob whose recipient is an FPC, not the admin.
 *   sponsoredFpc  Aztec's Sponsored FPC pays (needs --sponsoredFpcAddress). Default when
 *                 that flag is present. Not available on mainnet — Aztec deploys none there.
 *   passwordFpc   our PasswordFPC pays (needs --passwordFpcAddress + FPC_PASSWORD).
 *
 * Usage:
 *   pnpm bridge:fee-juice --recipient 0x15b7... --amount 10000 --network testnet
 *   pnpm bridge:fee-juice --recipient <fpc> --claimOnly '<blob>' --claimPayer admin -n mainnet
 *
 * Required:
 *   --recipient <address>          L2 address to receive fee juice
 *
 * Optional:
 *   --claimPayer <mode>            self | admin | sponsoredFpc | passwordFpc (see above)
 *   --sponsoredFpcAddress <addr>   Aztec's Sponsored FPC address (sponsoredFpc mode)
 *   --passwordFpcAddress <addr>    our PasswordFPC address (passwordFpc mode)
 *   --claimOnly <json>             replay a saved bridgeResult instead of bridging again
 *   --amount <number>              Amount in whole fee juice units (default: 1000)
 *   --network <network>            sandbox, testnet, or mainnet (default: testnet)
 *   --adminSecretKey <key>         Admin secret key (or ADMIN_SECRET_KEY env)
 *   --l1PrivateKey <key>           L1 private key (or L1_PRIVATE_KEY env)
 *   --l1RpcUrl <url>               L1 RPC URL (default: Sepolia public RPC)
 *   --timeout <seconds>            Bridge timeout (default: 600)
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY               Admin account secret key
 *   FPC_PASSWORD                   PasswordFPC fee password (passwordFpc mode)
 *   L1_PRIVATE_KEY                 L1 wallet private key for bridging
 *   L1_MNEMONIC                    L1 wallet mnemonic (fallback if no private key)
 */

import { parseArgs } from "node:util"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { ContractInitializationStatus } from "@aztec/aztec.js/wallet"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  TESTNET_NODE_URL,
  AZTEC_NODE_URL,
  L1_RPC_URL,
  L1_CHAIN_ID,
  Network,
  DEFAULT_CONTRACTS,
  PasswordFPCPaymentMethod,
} from "@obsidion/sdk"
import { getHardcodedArtifact } from "@obsidion/contracts"
import { FeeJuiceBridgeHandler } from "../src/fpc/FeeJuiceBridgeHandler.js"
import { FPCDeployer } from "../src/fpc/FPCDeployer.js"
import { assertFpcPassword } from "../src/secrets/assertFpcPassword.js"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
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
    claimPayer: { type: "string" },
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

Options:
  --claimPayer <mode>            Who pays the L2 claim tx:
                                   self          the claim pays its own fee (recipient must
                                                 be the deployed admin) — default
                                   admin         admin pays from its own fee juice — use to
                                                 replay a --claimOnly blob sent to an FPC
                                   sponsoredFpc  Aztec's SponsoredFPC (needs the address
                                                 below) — default when it is given
                                   passwordFpc   our PasswordFPC (needs its address below
                                                 plus FPC_PASSWORD)
  --sponsoredFpcAddress <addr>   Aztec's Sponsored FPC address (sponsoredFpc mode)
  --passwordFpcAddress <addr>    our PasswordFPC address (passwordFpc mode)
  --claimOnly <json>             Replay a saved bridgeResult instead of bridging again
  --amount <number>              Amount in whole fee juice units (default: 1000)
  -n, --network <network>        sandbox, testnet, or mainnet (default: testnet)
  --adminSecretKey <key>         Admin secret key (or ADMIN_SECRET_KEY env)
  --l1PrivateKey <key>           L1 private key (or L1_PRIVATE_KEY env)
  --l1Mnemonic <mnemonic>        L1 mnemonic (or L1_MNEMONIC env, fallback)
  --l1RpcUrl <url>               L1 RPC URL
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
  const claimPayerMode = String(
    values.claimPayer ?? (values.sponsoredFpcAddress ? "sponsoredFpc" : "self"),
  )
  if (!["self", "admin", "sponsoredFpc", "passwordFpc"].includes(claimPayerMode)) {
    console.error(
      `❌ --claimPayer must be one of: self, admin, sponsoredFpc, passwordFpc (got "${claimPayerMode}")`,
    )
    process.exit(1)
  }
  if (claimPayerMode === "sponsoredFpc" && !values.sponsoredFpcAddress) {
    console.error("❌ --claimPayer sponsoredFpc requires --sponsoredFpcAddress")
    process.exit(1)
  }
  if (claimPayerMode === "passwordFpc" && !values.passwordFpcAddress) {
    console.error("❌ --claimPayer passwordFpc requires --passwordFpcAddress")
    process.exit(1)
  }
  const selfPayingClaim = claimPayerMode === "self"

  const adminSecretKeyStr = values.adminSecretKey || process.env.ADMIN_SECRET_KEY
  if (!adminSecretKeyStr) {
    console.error("❌ --adminSecretKey or ADMIN_SECRET_KEY env is required")
    process.exit(1)
  }

  const rawL1PrivateKey = values.l1PrivateKey || process.env.L1_PRIVATE_KEY
  const l1PrivateKey =
    rawL1PrivateKey && !rawL1PrivateKey.startsWith("0x") ? `0x${rawL1PrivateKey}` : rawL1PrivateKey
  const l1Mnemonic = values.l1Mnemonic || process.env.L1_MNEMONIC
  // Claim-only sends only the L2 claim tx — no L1 signing material needed.
  if (!values.claimOnly && !l1PrivateKey && !l1Mnemonic) {
    console.error("❌ --l1PrivateKey / L1_PRIVATE_KEY or --l1Mnemonic / L1_MNEMONIC is required")
    process.exit(1)
  }

  const network = values.network as Network.SANDBOX | Network.TESTNET | Network.MAINNET
  // Validate rather than cast: an unrecognized value would silently take the testnet-shaped
  // defaults (node URL, L1 RPC, chain id) — the wrong chain during a mainnet break-glass.
  if (![Network.SANDBOX, Network.TESTNET, Network.MAINNET].includes(network)) {
    console.error(`❌ Invalid --network "${network}". Must be sandbox, testnet, or mainnet`)
    process.exit(1)
  }
  const isSandbox = network === Network.SANDBOX
  const recipient = AztecAddress.fromStringUnsafe(values.recipient)
  const amount = BigInt(values.amount!) * 10n ** 18n
  const timeout = parseInt(values.timeout!)
  const sponsoredFpcAddress = values.sponsoredFpcAddress

  const isMainnet = network === Network.MAINNET
  // Mainnet has no bundled Aztec node URL — it must come from env for this dev/ops script.
  const nodeUrl = isSandbox ? AZTEC_NODE_URL : isMainnet ? process.env.NODE_URL_MAINNET || "" : TESTNET_NODE_URL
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
    console.error("❌ --network mainnet requires NODE_URL_MAINNET (no default node URL for mainnet)")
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
  console.log(`  Aztec FPC:   ${sponsoredFpcAddress}`)
  console.log()

  // 1. Initialize wallet
  console.log("📡 Connecting to Aztec node...")
  const node = createAztecNodeClient(nodeUrl)
  const proverEnabled = !isSandbox
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled })
  console.log(`   Prover: ${proverEnabled ? "enabled" : "disabled"}`)

  // 2. Recover admin account (registers with PXE)
  console.log("👤 Loading admin account...")
  const adminSecret = Fr.fromString(adminSecretKeyStr)
  const adminAccount = await wallet.getAdminAccount(adminSecret, Fr.ONE)
  const adminAddress = adminAccount.getAddress()
  console.log(`   Admin: ${adminAddress.toString()}`)

  if (selfPayingClaim) {
    // The self-paying claim's fee payer must be the claim recipient, and the payer must be a
    // deployed account — fail with direct errors rather than opaque send failures.
    if (!recipient.equals(adminAddress)) {
      console.error(
        "❌ self-paying claim mode requires --recipient to be the admin address. For an " +
          "FPC recipient, pick a payer: --claimPayer admin (replaying a recovery blob), " +
          "--claimPayer passwordFpc, or --sponsoredFpcAddress.",
      )
      process.exit(1)
    }
    const metadata = await wallet.getContractMetadata(adminAddress)
    if (metadata.initializationStatus !== ContractInitializationStatus.INITIALIZED) {
      console.error(
        "❌ admin account is not deployed — self-paying claim mode needs a deployed admin. " +
          "Run the fresh-network genesis procedure first (docs/deploy-runbook.md).",
      )
      process.exit(1)
    }
    console.log("   Self-paying claim mode: the claim tx pays its own fee from the bridged juice")
  }

  // 3. Create L1 client. Claim-only never signs or reads L1 — the handler's constructor
  // just needs a client object, so a well-known placeholder key satisfies it there.
  console.log("🔗 Connecting to L1...")
  const ANVIL_PLACEHOLDER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
  const l1Client = l1PrivateKey
    ? FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
        l1PrivateKey as `0x${string}`,
        l1RpcUrl,
        l1ChainId,
      )
    : l1Mnemonic
      ? FeeJuiceBridgeHandler.createL1ClientFromMnemonic(l1Mnemonic as string, 0, l1RpcUrl, l1ChainId)
      : FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(ANVIL_PLACEHOLDER_KEY, l1RpcUrl, l1ChainId)

  // 4. Create bridge handler
  const bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, l1ChainId)

  // 5. Log current balances (claim-only reads nothing from L1 — and the faucet mint below
  // reverts outside sandbox, which would kill the exact retry that mode exists for)
  const currentL2Balance = await bridgeHandler.getL2Balance(recipient, adminAddress)
  console.log(`   L2 fee juice balance (recipient): ${currentL2Balance}`)

  if (!values.claimOnly) {
    let currentL1 = await bridgeHandler.getL1Balance()
    console.log(`   L1 fee juice balance: ${currentL1}`)
    if (currentL1 < amount) {
      // The L1 faucet mint is available on sandbox and testnet; mainnet fee juice must be acquired
      // out of band.
      if (network === Network.MAINNET) {
        console.error(
          `❌ Insufficient L1 fee-juice balance: have ${currentL1}, need ${amount}. ` +
            `Mainnet fee juice is not mintable — fund the L1 account and re-run.`,
        )
        process.exit(1)
      }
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
  }

  // 6. Bridge from L1 to L2 (or use saved bridge result for claim-only mode)
  let bridgeResult
  if (values.claimOnly) {
    console.log("\n📋 Claim-only mode — using saved bridge result")
    const saved = JSON.parse(String(values.claimOnly)) as Record<string, unknown>
    for (const field of ["claimAmount", "claimSecret", "messageHash", "messageLeafIndex"]) {
      if (typeof saved[field] !== "string") {
        console.error(`❌ --claimOnly blob is missing "${field}" — paste the printed bridgeResult JSON verbatim`)
        process.exit(1)
      }
    }
    bridgeResult = {
      claimAmount: BigInt(saved.claimAmount as string),
      claimSecret: Fr.fromString(saved.claimSecret as string),
      messageHash: saved.messageHash as string,
      messageLeafIndex: BigInt(saved.messageLeafIndex as string),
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

  if (selfPayingClaim) {
    // 7/8. Self-paying claim: ONE minimal admin tx whose fee method is
    // FeeJuicePaymentMethodWithClaim. Fee setup (claim_and_end_setup) consumes the L1→L2
    // message and credits the admin with the remainder — the message is consumed exactly
    // once, as the fee. Never also call FeeJuice.claim with this bridgeResult: the message
    // is already spent.
    console.log("\n📥 Claiming fee juice via self-paying admin tx...")
    const claimSendOptions = await bridgeHandler.createFeePaymentMethodWithClaim({
      sender: adminAddress,
      bridgeResult,
    })
    const feeJuiceL2 = await bridgeHandler.getFeeJuiceContractL2()
    await feeJuiceL2.methods.check_balance(0n).send(claimSendOptions)
    console.log("   ✅ Claimed (fee paid from the claimed juice)")
  } else {
    // 7. Resolve the claim payer. `admin` leaves it undefined: claim() then sends a bare
    // `{ from }`, which the account entrypoint pays from the admin's own fee juice.
    let claimPayer: FeePaymentMethod | undefined
    if (claimPayerMode === "sponsoredFpc") {
      console.log("\n🔧 Registering Aztec's Sponsored FPC for claim tx fee...")
      const fpcDeployer = new FPCDeployer(wallet)
      claimPayer = await fpcDeployer.registerAndGetExistingSponsoredFPC(sponsoredFpcAddress)
      console.log("   ✅ Aztec FPC registered")
    } else if (claimPayerMode === "passwordFpc") {
      console.log("\n🔧 Registering PasswordFPC for claim tx fee...")
      const password = assertFpcPassword()
      const fpcAddress = AztecAddress.fromStringUnsafe(String(values.passwordFpcAddress))
      const instance = await wallet.node.getContract(fpcAddress)
      if (!instance) {
        console.error(`❌ PasswordFPC ${fpcAddress.toString()} not found on-chain`)
        process.exit(1)
      }
      // Register class + instance so fee_entrypoint_private resolves during simulation.
      const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.passwordFPC)
      await wallet.pxe.registerContractClass(artifact)
      await wallet.pxe.registerContract(instance)
      const { txsLimits } = await wallet.node.getNodeInfo()
      claimPayer = new PasswordFPCPaymentMethod(
        password,
        fpcAddress,
        GasSettings.fallback({
          maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(2),
          gasLimits: Gas.from(txsLimits.gas),
        }),
      )
      console.log("   ✅ PasswordFPC registered")
    } else {
      console.log("\n📥 Claim fee paid by the admin's own fee juice")
    }

    // 8. Claim fee juice on L2
    console.log("\n📥 Claiming fee juice on L2...")
    await bridgeHandler.claim(bridgeResult, recipient, adminAddress, false, claimPayer)
    console.log("   ✅ Claimed")
  }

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
