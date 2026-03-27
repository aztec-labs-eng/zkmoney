import { ZKPEscrowClaimTransactionResult } from "../../../utils/types.js"
import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService } from "../types.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { OuterCircuitInputs } from "../../../identity/OuterCircuitInputsHelper.js"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { Capsule } from "@aztec/stdlib/tx"
import assert from "assert"

export class PaylinkZKPNameClaimService extends ServiceBase implements ClaimService {
  private sender: Account
  public contractAddress?: AztecAddress // Stored after claim registration

  constructor(wallet: ObsidionWallet, sender: Account) {
    super(wallet)
    this.sender = sender
  }

  /**
   * Claim a payment using zkPassport name proof
   */
  public async claimPayment(
    contractInstance: ContractBase,
    proof: OuterCircuitInputs,
    recipient: Account,
    options?: MethodOptions<{ capsules?: Capsule[] }>,
  ): Promise<ZKPEscrowClaimTransactionResult> {
    this.emitInit()

    assert(contractInstance, "Contract instance does not have a claim method")

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)
    if (options?.capsules?.length) {
      sendOptions.capsules = [...(sendOptions.capsules ?? []), ...options.capsules]
    }

    const initFn = async () => {
      const interaction = contractInstance.methods.claim!(proof)
      return { interaction }
    }

    const buildResult = ({ txHash, receipt }: Record<string, unknown>) => ({
      txHash: txHash as string,
      receipt: receipt as TxReceipt,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: {
        ...sendOptions,
        from: recipient.getAddress(),
        additionalScopes: [contractInstance.address],
      },
      profile: options?.profile,
    })
  }
}
