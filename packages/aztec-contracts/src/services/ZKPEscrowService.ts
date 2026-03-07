import { ZKPEscrowClaimTransactionResult } from "../utils/types.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import type { ClaimService } from "./paylink/types.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { FieldLike } from "@aztec/aztec.js/abi"
import { OuterCircuitInputs } from "../identity/OuterCircuitInputsHelper.js"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { TxReceipt } from "@aztec/aztec.js/tx"
import assert from "assert"

export type ZKPEscrowAsset = {
  name: string
  symbol: string
  address: string
  decimals: number
  balance?: number
  publicBalance?: number
  privateBalance?: number
  price?: number
  change?: number
  changeAmount?: number
  logo?: string
}

type EscrowConstructorParams = {
  amount: bigint
  name_hash: FieldLike
  token: AztecAddress
  registry_address: AztecAddress
  from_claimable: bigint
  until_claimable: bigint
}

export class ZKPEscrowService extends ServiceBase implements ClaimService {
  private sender: Account
  private registryAddress: AztecAddress // This is placeholder
  private tokenAddress: AztecAddress
  public contractAddress?: AztecAddress // Stored after claim registration

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    registryAddress: AztecAddress,
    tokenAddress: AztecAddress,
  ) {
    super(wallet)
    this.sender = sender
    this.registryAddress = registryAddress
    this.tokenAddress = tokenAddress
  }

  /**
   * Claim a payment using zkPassport name proof
   */
  public async claimPayment(
    contractInstance: ContractBase,
    proof: OuterCircuitInputs,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<ZKPEscrowClaimTransactionResult> {
    this.emitInit()

    assert(contractInstance, "Contract instance does not have a claim method")

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const initFn = async () => {
      const interaction = contractInstance.methods.claim!(proof, this.tokenAddress)
      return { interaction }
    }

    const buildResult = ({ txHash, receipt }: Record<string, unknown>) => ({
      txHash: txHash as string,
      receipt: receipt as TxReceipt,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: recipient.getAddress() },
      profile: options?.profile,
    })
  }
}
