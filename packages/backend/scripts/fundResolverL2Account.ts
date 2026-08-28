#!/usr/bin/env tsx
/**
 * Tops up the fee juice the resolver-service's SIPA broadcaster spends.
 *
 * The broadcaster pays every `broadcast_sipa` from the resolver's own L2 account — no FPC — and an
 * empty balance stalls the whole deposit rail: the SIPA is discovered, never broadcast, never
 * swept, and the wallet's deposit sits pending forever. Upstream that balance comes from oxide's
 * resolver cutover; sandbox parity has no equivalent, so it comes from here.
 *
 * Idempotent: a no-op once the account holds --minBalance, so the bring-up can call it every run.
 *
 * Usage:
 *   pnpm oxide:sandbox:fund-resolver [--amount 1000] [--minBalance 100]
 */
import { parseArgs } from "node:util"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  AZTEC_NODE_URL,
  L1_CHAIN_ID,
  L1_RPC_URL,
  createNode,
  getSponsoredFeePaymentMethod,
  registerSponsoredFPC,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { FeeJuiceBridgeHandler } from "../src/fpc/FeeJuiceBridgeHandler.js"
import { getDeployAdminAccount } from "../src/adminAccount.js"
import { resolverL2Address } from "./deploySandboxOxide.js"
import dotenv from "dotenv"

dotenv.config()

const ANVIL_ACCOUNT_0 = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const FEE_JUICE = 10n ** 18n

const { values } = parseArgs({
  options: {
    amount: { type: "string", default: "1000" },
    minBalance: { type: "string", default: "100" },
    aztecNodeUrl: { type: "string" },
    l1RpcUrl: { type: "string" },
    l1PrivateKey: { type: "string" },
    timeout: { type: "string", default: "600" },
  },
})

async function main(): Promise<void> {
  const adminSecretKey = process.env.ADMIN_SECRET_KEY
  if (!adminSecretKey) throw new Error("ADMIN_SECRET_KEY is required (packages/backend/.env)")

  const nodeUrl = values.aztecNodeUrl ?? process.env.AZTEC_NODE_URL ?? AZTEC_NODE_URL
  const l1RpcUrl = values.l1RpcUrl ?? process.env.L1_RPC_URL ?? L1_RPC_URL.LOCAL
  const l1PrivateKey = (values.l1PrivateKey ??
    process.env.L1_PRIVATE_KEY ??
    ANVIL_ACCOUNT_0) as `0x${string}`
  const recipient = AztecAddress.fromStringUnsafe(await resolverL2Address())

  const node = createNode(nodeUrl)
  const wallet = await ObsidionWalletBackend.create(node, { proverEnabled: false })
  const admin = await getDeployAdminAccount(wallet, Fr.fromString(adminSecretKey))
  const l1Client = FeeJuiceBridgeHandler.createL1ClientFromPrivateKey(
    l1PrivateKey,
    l1RpcUrl,
    L1_CHAIN_ID.LOCAL,
  )
  const handler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, L1_CHAIN_ID.LOCAL)

  const balance = await handler.getL2Balance(recipient, admin.getAddress())
  const floor = BigInt(values.minBalance!) * FEE_JUICE
  console.log(`resolver L2 account ${recipient.toString()}`)
  console.log(`  fee juice: ${balance} (floor ${floor})`)
  if (balance >= floor) {
    console.log("  already funded — nothing to do")
    return
  }

  // The bridge drives its own empty blocks on sandbox and those txs pay through the sponsored
  // method, so the FPC has to be registered before the bridge, not just before the claim.
  await registerSponsoredFPC(wallet.pxe)
  const paymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  const amount = BigInt(values.amount!) * FEE_JUICE
  console.log(`  bridging ${values.amount} fee juice...`)
  const final = await handler.bridgeAndClaim(
    amount,
    recipient,
    admin.getAddress(),
    true,
    parseInt(values.timeout!, 10),
    admin,
    paymentMethod,
  )
  console.log(`  fee juice: ${balance} → ${final}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
