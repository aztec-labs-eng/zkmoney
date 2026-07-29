import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { Account } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { ANVIL_TEST_MNEMONIC, L1_CHAIN_ID } from "@obsidion/core/constants"
import type { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import { FeeJuiceBridgeHandler } from "./fpc/FeeJuiceBridgeHandler.js"

const SPONSOR_FPC_FEE_JUICE_AMOUNT = process.env.SPONSOR_FPC_FEE_JUICE_AMOUNT
  ? BigInt(process.env.SPONSOR_FPC_FEE_JUICE_AMOUNT)
  : 1000n * 10n ** 18n
// Refill when the balance drops below this — a dust remainder is as unusable as zero.
const MIN_BALANCE_THRESHOLD = process.env.SPONSOR_FPC_MIN_BALANCE
  ? BigInt(process.env.SPONSOR_FPC_MIN_BALANCE)
  : 100n * 10n ** 18n
const DRIVE_TIMEOUT_SECONDS = 120

export interface EnsureSponsorFpcFundedParams {
  /** Deployment wallet (sandbox admin). */
  wallet: ObsidionWalletBackend
  /** Account whose address drives the empty-tx block advancement. */
  from: Account
  /** Fee payment for the claim + drive txs (canonical SponsoredFPC — free in sandbox). */
  paymentMethod: FeePaymentMethod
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

  const l1Client = FeeJuiceBridgeHandler.createL1ClientFromMnemonic(
    ANVIL_TEST_MNEMONIC,
    0,
    l1RpcUrl,
    L1_CHAIN_ID.LOCAL,
  )
  const bridgeHandler = new FeeJuiceBridgeHandler(wallet, l1Client, l1RpcUrl, L1_CHAIN_ID.LOCAL)

  const existing = await bridgeHandler.getL2Balance(sponsorFpcAddress, from.getAddress())
  if (existing >= MIN_BALANCE_THRESHOLD) {
    console.log(`   sponsorFPC fee-juice balance ${existing} — no funding needed`)
    return existing
  }

  // Mint on L1 whenever a FeeAssetHandler is reachable: a stock sandbox
  // advertises it via node info; the migration harness deploys it unadvertised,
  // so FEE_ASSET_HANDLER supplies the address (FeeJuiceBridgeHandler wires it in
  // from the same env). Without either, minting is impossible and the bridge
  // falls back to the deployer's pre-funded L1 balance.
  const feeAssetHandler = (await wallet.node.getNodeInfo()).l1ContractAddresses
    .feeAssetHandlerAddress
  const canMintOnL1 =
    (feeAssetHandler !== undefined && !feeAssetHandler.isZero()) || !!process.env.FEE_ASSET_HANDLER

  console.log(
    `   sponsorFPC balance ${existing} below ${MIN_BALANCE_THRESHOLD} — bridging ` +
      `${SPONSOR_FPC_FEE_JUICE_AMOUNT} fee juice (mint=${canMintOnL1}) into ${sponsorFpcAddress.toString()}...`,
  )
  const balance = await bridgeHandler.bridgeAndClaim(
    SPONSOR_FPC_FEE_JUICE_AMOUNT,
    sponsorFpcAddress,
    from.getAddress(),
    canMintOnL1,
    DRIVE_TIMEOUT_SECONDS,
    from,
    paymentMethod,
  )
  console.log(`   sponsorFPC funded — L2 fee-juice balance: ${balance}`)
  return balance
}
