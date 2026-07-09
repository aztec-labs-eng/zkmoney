import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { createLogger } from "@aztec/foundation/log"
import { sendEmptyTxs } from "@obsidion/sdk"
import { ANVIL_TEST_MNEMONIC, L1_CHAIN_ID } from "@obsidion/core/constants"
import { FeeJuiceBridgeHandler } from "../fees/src/FeeJuiceBridgeHandler.js"

const DRIVE_TIMEOUT_MS = 2 * 60 * 1000

export interface EnsureSponsorFpcFundedParams {
  /** Deployment wallet (sandbox admin). */
  wallet: { node: unknown }
  /** Account whose address drives the empty-tx block advancement. */
  from: { getAddress(): AztecAddress }
  /** Fee payment for the claim + drive txs (canonical SponsoredFPC — free in sandbox). */
  paymentMethod: unknown
  sponsorFpcAddress: AztecAddress
  l1RpcUrl: string
}

/**
 * Sandbox-only check-and-fund for our sponsorFPC. The sandbox deploy path never
 * bridges fee juice into the FPC it deploys (testnet/mainnet fund it at deploy),
 * so any tx routed through it as fee payer fails with "Insufficient fee payer
 * balance". No-op when the FPC already holds a public fee-juice balance;
 * otherwise bridges via the L1 portal and claims on L2, driving blocks until the
 * message ripens. Returns the FPC's final balance.
 */
export async function ensureSponsorFpcFunded(
  params: EnsureSponsorFpcFundedParams,
): Promise<bigint> {
  const { wallet, from, paymentMethod, sponsorFpcAddress, l1RpcUrl } = params

  const feeJuiceAddress = (await (wallet.node as never as {
    getProtocolContractAddresses(): Promise<{ feeJuice: AztecAddress }>
  }).getProtocolContractAddresses()).feeJuice
  const feeJuice = FeeJuiceContract.at(feeJuiceAddress, wallet as never)

  const readBalance = async (): Promise<bigint> => {
    const { result } = await feeJuice.methods
      .balance_of_public(sponsorFpcAddress)
      .simulate({ from: sponsorFpcAddress } as never)
    return BigInt(result as never)
  }

  const existing = await readBalance()
  if (existing > 0n) {
    console.log(`   sponsorFPC fee-juice balance ${existing} — no funding needed`)
    return existing
  }

  const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
    ANVIL_TEST_MNEMONIC,
    0,
    l1RpcUrl,
    L1_CHAIN_ID.LOCAL,
  )
  const portalManager = await L1FeeJuicePortalManager.new(
    wallet.node as never,
    l1Client,
    createLogger("ensureSponsorFpcFunded"),
  )

  console.log(`   Bridging fee juice into sponsorFPC at ${sponsorFpcAddress.toString()}...`)
  const claim = await portalManager.bridgeTokensPublic(sponsorFpcAddress, undefined, true)
  console.log(`   Bridged ${claim.claimAmount} — waiting for the L1->L2 message to ripen...`)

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
    throw new Error(
      `Timed out after ${DRIVE_TIMEOUT_MS / 1000}s waiting for the bridge message to ripen`,
    )
  }

  console.log("   Message ready — claiming on L2...")
  await feeJuice.methods
    .claim(sponsorFpcAddress, claim.claimAmount, claim.claimSecret, claim.messageLeafIndex)
    .send({ from: from.getAddress(), fee: { paymentMethod } } as never)

  const balance = await readBalance()
  console.log(`   sponsorFPC funded — L2 fee-juice balance: ${balance}`)
  return balance
}
