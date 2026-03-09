/**
 * L2 Refunder - Executes L2 refund transactions for expired paylinks.
 *
 * Follows the same pattern as the e2e refund test (spme.test.ts):
 * 1. Load paylink contract artifact
 * 2. Create authwit (Schnorr signature from paylinkSecret)
 * 3. Call refund_deposit on the paylink contract
 */

import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract } from "@aztec/aztec.js/contracts"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { TxHash } from "@aztec/stdlib/tx"
import type { ContractService } from "@obsidion/sdk"
import type { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { PaylinkRecord } from "./RelayerState.js"

export interface L2RefunderConfig {
  /** L2 token contract address */
  tokenAddress: AztecAddress
  /** L2 bridge contract address */
  bridgeAddress: AztecAddress
}

export interface RefundResult {
  txHash: string
  blockNumber: number
}

// Note: This is for paylinks refunds going from L2 to L1.

export class L2toL1Refunder {
  private logger: Logger

  constructor(
    private wallet: ObsidionWalletBackend,
    private adminAccount: BaseAccount,
    private contractService: ContractService,
    private config: L2RefunderConfig,
    private sponsoredFeePaymentMethod?: FeePaymentMethod,
  ) {
    this.logger = createLogger("L2toL1Refunder")
  }

  /**
   * Execute a refund for an expired paylink.
   *
   * Steps:
   * 1. Load the paylink contract via its artifact
   * 2. Create an authwit for the bridge to burn_private from the paylink
   * 3. Call refund_deposit on the paylink contract
   * 4. Return the tx hash and block number
   */
  async refundPaylink(record: PaylinkRecord): Promise<RefundResult> {
    this.logger.info(`Refunding paylink: ${record.paylinkAddress}`)

    const paylinkAddress = AztecAddress.fromString(record.paylinkAddress)
    const paylinkSecret = Fr.fromString(record.paylinkSecret)

    // 1. Load paylink contract
    const paylinkArtifact = await this.contractService.getArtifactForContract(record.paylinkType)
    const paylinkContract = Contract.at(paylinkAddress, paylinkArtifact, this.wallet)

    // 2. Load token contract and create authwit
    const tokenArtifact = await this.contractService.getArtifactForContract("USDC")
    const tokenContract = Contract.at(this.config.tokenAddress, tokenArtifact, this.wallet)
    const amount = BigInt(record.amount)

    const burnCall = tokenContract.methods.burn_private(paylinkAddress, amount, 0)
    const chainInfo = await this.wallet.getChainInfo()
    const messageHash = await computeAuthWitMessageHash(
      { caller: this.config.bridgeAddress, action: burnCall },
      chainInfo,
    )

    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

    // 3. Call refund_deposit
    const l1RecipientEthAddress = EthAddress.fromString(record.l1SenderAddress)
    const portalAddress = EthAddress.fromString(record.portalAddress)

    const interaction = paylinkContract.methods.refund_deposit(
      this.config.tokenAddress,
      this.config.bridgeAddress,
      new Fr(BigInt(record.l1ChainId)),
      l1RecipientEthAddress,
      portalAddress,
    )

    const sendOptions = {
      from: this.adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: this.sponsoredFeePaymentMethod
        ? { paymentMethod: this.sponsoredFeePaymentMethod }
        : undefined,
    }

    await interaction.simulate(sendOptions)

    this.logger.info(`Sending refund tx for ${record.paylinkAddress}...`)
    const tx = await interaction.send(sendOptions)
    this.logger.info(`Refund tx sent: ${tx.txHash.toString()}`)

    let blockNumber = tx.blockNumber ?? 0
    if (blockNumber === 0) {
      // send() may return before tx is mined; wait for receipt to get block number
      blockNumber = await this.waitForBlockNumber(tx.txHash)
    }

    return {
      txHash: tx.txHash.toString(),
      blockNumber,
    }
  }

  private async waitForBlockNumber(txHash: { toString(): string }): Promise<number> {
    const node = (this.wallet as ObsidionWalletBackend).node
    const hash = TxHash.fromString(txHash.toString())
    const deadline = Date.now() + 120_000 // 2 min
    while (Date.now() < deadline) {
      const receipt = await node.getTxReceipt(hash)
      if (receipt?.blockNumber != null && receipt.blockNumber > 0) {
        return Number(receipt.blockNumber)
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
    throw new Error(`Timed out waiting for refund tx ${txHash.toString()} to be mined`)
  }
}
