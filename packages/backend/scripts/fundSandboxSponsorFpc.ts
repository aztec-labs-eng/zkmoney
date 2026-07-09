import { readFileSync } from "fs"
import { resolve } from "path"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createLogger } from "@aztec/foundation/log"
import { sendEmptyTxs } from "@obsidion/sdk"
import { FeeJuiceBridgeHandler } from "../fees/src/FeeJuiceBridgeHandler.js"
import { ANVIL_TEST_MNEMONIC, L1_CHAIN_ID } from "@obsidion/core/constants"
import { createAztecDeploymentWallet } from "./deploySandboxOxide.js"

const DEFAULT_AZTEC_NODE_URL = "http://localhost:8080"
const DEFAULT_L1_RPC_URL = "http://localhost:8555"
const DEFAULT_REGISTRY_PATH = "address-registry/deployed-contracts.json"
const DEFAULT_VERSION = "0.0.2"
const DRIVE_TIMEOUT_MS = 2 * 60 * 1000

function env(name: string, fallback: string): string {
  return process.env[name] || fallback
}

function readSponsorFpcAddress(version: string): string {
  const registry = JSON.parse(readFileSync(resolve(DEFAULT_REGISTRY_PATH), "utf8"))
  const address = registry[version]?.sponsorFPC?.address?.sandbox
  if (!address) {
    throw new Error(`sponsorFPC has no sandbox address recorded for version ${version} — deploy it first`)
  }
  return address
}

/**
 * Sandbox's sponsorFPC deploy path never bridges fee-juice into the contract it deploys — unlike
 * testnet/mainnet, which fund it as part of deployment — so it has zero real balance, and any tx
 * routed through it as fee payer fails with "Insufficient fee payer balance". This bridges +
 * claims fee-juice directly into an already-deployed sponsorFPC, paid via the canonical
 * SponsoredFPC (free/unlimited in sandbox).
 *
 * Drives L2 blocks with the same interleaved check-then-drive loop as fundSipaSandbox.ts, instead
 * of relying on FeeJuiceBridgeHandler.bridge()'s single fixed-count block nudge before its
 * wait-for-ready call — that nudge isn't guaranteed sufficient, and once it's not, the wait has no
 * further driving to fall back on and just busy-polls forever.
 */
async function main(): Promise<void> {
  const l1RpcUrl = env("L1_RPC_URL", DEFAULT_L1_RPC_URL)
  const version = env("OXIDE_SANDBOX_VERSION_OBSIDION", DEFAULT_VERSION)
  const sponsorFpcAddress = AztecAddress.fromString(readSponsorFpcAddress(version))

  const { wallet, from, paymentMethod } = await createAztecDeploymentWallet(
    env("AZTEC_NODE_URL", DEFAULT_AZTEC_NODE_URL),
  )

  try {
    const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
      ANVIL_TEST_MNEMONIC,
      0,
      l1RpcUrl,
      L1_CHAIN_ID.LOCAL,
    )
    const portalManager = await L1FeeJuicePortalManager.new(
      wallet.node as never,
      l1Client,
      createLogger("fundSandboxSponsorFpc"),
    )

    console.log(`Bridging fee juice into sponsorFPC at ${sponsorFpcAddress.toString()}...`)
    const claim = await portalManager.bridgeTokensPublic(sponsorFpcAddress, undefined, true)
    console.log(`Bridged ${claim.claimAmount} — waiting for the L1->L2 message to become consumable...`)

    const messageHash = Fr.fromHexString(claim.messageHash)
    const deadline = Date.now() + DRIVE_TIMEOUT_MS
    let ready = false
    while (Date.now() < deadline) {
      if (await isL1ToL2MessageReady(wallet.node as never, messageHash)) {
        ready = true
        break
      }
      await sendEmptyTxs(wallet as never, from as never, 2, paymentMethod as never)
    }
    if (!ready) {
      throw new Error(`Timed out after ${DRIVE_TIMEOUT_MS / 1000}s waiting for the bridge message to ripen`)
    }

    console.log("Message ready — claiming on L2...")
    const feeJuiceAddress = (await wallet.node.getProtocolContractAddresses()).feeJuice
    const feeJuice = FeeJuiceContract.at(feeJuiceAddress, wallet as never)
    await feeJuice.methods
      .claim(sponsorFpcAddress, claim.claimAmount, claim.claimSecret, claim.messageLeafIndex)
      .send({ from: from.getAddress(), fee: { paymentMethod } } as never)

    const { result: balance } = await feeJuice.methods
      .balance_of_public(sponsorFpcAddress)
      .simulate({ from: sponsorFpcAddress } as never)
    console.log(`Done. sponsorFPC L2 balance: ${balance}`)
  } finally {
    await wallet.stop()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
