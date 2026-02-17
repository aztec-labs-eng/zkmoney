import { PartialAddress } from "@aztec/stdlib/contract"
import { computeAddress, deriveKeys } from "@aztec/stdlib/keys"
import { ZKPEscrowContract } from "../artifacts/ZKPEscrow.js"
import {
  ZKPEscrowClaimTransactionResult,
  ZKPEscrowRefundTransactionResult,
} from "../utils/types.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { ContractName, ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { TokenService } from "./TokenService.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { FieldLike } from "@aztec/aztec.js/abi"
import { OuterCircuitInputs } from "../identity/OuterCircuitInputsHelper.js"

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

export class ZKPEscrowService extends ServiceBase {
  private contractService: ContractService = ContractService.getInstance()
  private sender: Account
  private tokenService: TokenService
  private registryAddress: AztecAddress
  public contractAddress?: AztecAddress // Stored after claim registration

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    registryAddress: AztecAddress,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.registryAddress = registryAddress
  }

  /**
   * Claim a payment using zkPassport name proof
   */
  public async claimPayment(
    secret: Fr,
    initHash: Fr,
    tokenAddress: AztecAddress,
    proof: OuterCircuitInputs,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<ZKPEscrowClaimTransactionResult> {
    this.emitInit()

    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.zkpEscrow)

    const zkpEscrowAddress = await this.registerPaylinkContract(secret, initHash, artifact)
    this.contractAddress = zkpEscrowAddress

    console.log("zkpEscrowAddress: ", zkpEscrowAddress.toString())

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)
    const zkpEscrowInstance = await ZKPEscrowContract.at(zkpEscrowAddress, artifact, this.wallet)

    const initFn = async () => {
      const interaction = zkpEscrowInstance.methods.claim(proof, tokenAddress)
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: recipient.getAddress() },
      profile: options?.profile,
    })
  }

  // TODO: these will be moved to centralised service
  /**
   * Refund a payment back to the sender
   */
  public async refundPayment(
    zkpEscrowSecretStr: string,
    partialAddressStr: string,
    account: Account,
    options?: MethodOptions,
  ): Promise<ZKPEscrowRefundTransactionResult> {
    this.emitInit()

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const secret = Fr.fromString(zkpEscrowSecretStr)
    const paddy: PartialAddress = Fr.fromString(partialAddressStr)

    await this.wallet.pxe.registerAccount(secret, paddy)

    const zkpEscrowPublicKeys = (await deriveKeys(secret)).publicKeys
    const zkpEscrowAddress = await computeAddress(zkpEscrowPublicKeys, paddy)
    const artifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.zkpEscrow as ContractName,
    )

    const zkpEscrowInstance = ZKPEscrowContract.at(zkpEscrowAddress, artifact, this.wallet)

    const initFn = async () => {
      const interaction = zkpEscrowInstance.methods.refund_deposit(
        AztecAddress.fromString(tokenAddressStr),
      )
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: this.sender.getAddress() },
      profile: options?.profile,
    })
  }
}
