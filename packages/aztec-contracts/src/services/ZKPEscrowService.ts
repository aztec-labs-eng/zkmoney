import { PartialAddress } from "@aztec/stdlib/contract"
import { computeAddress, deriveKeys, computePartialAddress } from "@aztec/stdlib/keys"
import { ZKPEscrowContract } from "../artifacts/ZKPEscrow.js"
import { TESTNET_TIMEOUT, WALLET_URL } from "../utils/constants.js"
import {
  ZKPEscrowCreateTransactionResult,
  ZKPEscrowClaimTransactionResult,
  ZKPEscrowRefundTransactionResult,
} from "../utils/types.js"
import { assert } from "ts-essentials"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { ContractName, ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { TokenService } from "./TokenService.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { ZKPassportHelper } from "../identity/ZkPassportHelper.js"
import { getDiscloseParameterCommitment } from "@zkpassport/utils"
import { ContractProofData } from "./IdentityRegistryService.js"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { FieldLike } from "@aztec/aztec.js/abi"

// ZKPEscrow contract class ID
// TODO: Determine the actual class ID for ZKP Escrow contract
const ZKP_ESCROW_CLASS_ID = new Fr(0x0n) // Placeholder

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
  private emailRegistryAddress: AztecAddress
  public contractAddress?: AztecAddress // Stored after claim registration

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    emailRegistryAddress: AztecAddress,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.emailRegistryAddress = emailRegistryAddress
  }

  /**
   * Create a ZKP Escrow contract that can be claimed with a name proof (no-deployment approach)
   */
  public async createZKPEscrow(
    firstName: string,
    lastName: string,
    amount: string,
    asset: ZKPEscrowAsset,
    from_claimable: number,
    until_claimable: number,
    options?: MethodOptions,
  ): Promise<ZKPEscrowCreateTransactionResult> {
    this.emitInit()

    try {
      // Format name and calculate parameter commitment (name hash)
      const nameData = ZKPassportHelper.formatName(firstName, lastName)
      const paramCommitment = await getDiscloseParameterCommitment(
        nameData.discloseMask,
        nameData.disclosedBytes,
      )
      const nameHash = "0x" + paramCommitment.toString(16)

      // Convert amount
      const floatAmount = parseFloat(amount)
      if (isNaN(floatAmount) || floatAmount <= 0) {
        throw new Error("Invalid amount")
      }
      const amountWithDecimals = floatAmount * 10 ** asset.decimals
      const sendAmount = BigInt(Math.floor(amountWithDecimals))

      // Create constructor params
      const constructorParams: EscrowConstructorParams = {
        amount: sendAmount,
        name_hash: paramCommitment,
        registry_address: this.emailRegistryAddress,
        token: AztecAddress.fromString(asset.address),
        from_claimable: BigInt(from_claimable),
        until_claimable: BigInt(until_claimable),
      }

      // Get artifact
      const artifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.zkpEscrow as ContractName,
      )

      // Generate random secret
      const secret = Fr.random()
      const secretStr = secret.toString()

      // Create instance using no-deployment approach
      const instance = await getContractInstanceFromInstantiationParams(artifact, {
        constructorArgs: [
          constructorParams.amount,
          constructorParams.name_hash,
          constructorParams.token,
          constructorParams.registry_address,
          constructorParams.from_claimable,
          constructorParams.until_claimable,
        ],
        salt: new Fr(0n),
        publicKeys: (await deriveKeys(secret)).publicKeys,
      })

      // Register contract
      const zkpContract = await this.wallet.registerContract(instance, artifact, secret)
      const zkpEscrowAddress = zkpContract.address
      const zkpPartialAddress = await computePartialAddress(instance)
      const partialAddressStr = zkpPartialAddress.toString()

      // Get token contract
      const tokenArtifact = await this.contractService.getArtifactForContract(
        asset.symbol as ContractName,
      )
      const tokenInstance = await this.contractService.getContractWithArtifactAndAddress(
        AztecAddress.fromString(asset.address),
        this.wallet,
        tokenArtifact,
      )

      // Create token transfer call
      const tokenTransferCall = tokenInstance.methods.transfer_private_to_private(
        this.sender.getAddress(),
        zkpEscrowAddress,
        sendAmount,
        0,
      )

      // Create auth witness
      const authwit = await this.wallet.createAuthWit(this.sender.getAddress(), {
        caller: zkpEscrowAddress,
        call: await tokenTransferCall.getFunctionCall(),
      })

      // Get ZKPEscrow contract instance
      const zkpEscrowInstance = ZKPEscrowContract.at(zkpEscrowAddress, artifact, this.wallet)

      // Call constructor
      const constructorCall = zkpEscrowInstance.methods.constructor(
        constructorParams.amount,
        constructorParams.name_hash,
        constructorParams.token,
        constructorParams.registry_address,
        constructorParams.from_claimable,
        constructorParams.until_claimable,
      )

      this.emitProveAndSend()

      console.log("zkpEscrow address: ", zkpEscrowAddress.toString())
      console.log("sender address: ", this.sender.getAddress().toString())

      // Send transaction
      const tx = constructorCall.send({
        from: this.sender.getAddress(),
        authWitnesses: [authwit],
      })

      const txHash = (await tx.getTxHash()).toString()
      const senderAddress = this.sender.getAddress().toString()

      // Return immediately with ZKP escrow data + a promise for completion
      return {
        txPromise: tx
          .wait({ timeout: TESTNET_TIMEOUT })
          .then(() => {
            this.emitSuccess(txHash)
            return {
              txHash,
              zkpEscrowSecret: secretStr,
              senderAddress,
              partialAddress: partialAddressStr,
              firstName,
              lastName,
              tokenAddress: asset.address,
              nameHash,
            }
          })
          .catch((error) => {
            console.error("ZKP Escrow creation failed during wait:", error)
            this.emitFailed(txHash)
            throw error
          }),
        txHash: Promise.resolve(txHash),
        zkpEscrowSecret: secretStr,
        senderAddress,
        partialAddress: partialAddressStr,
        firstName,
        lastName,
        tokenAddress: asset.address,
        nameHash,
      }
    } catch (error) {
      console.error("ZKP Escrow creation failed:", error)
      this.emitFailed(undefined)
      throw error
    }
  }

  /**
   * Claim a payment using zkPassport name proof
   */
  public async claimPayment(
    zkpEscrowSecretStr: string,
    senderAddressStr: string,
    initHashStr: string,
    tokenAddressStr: string,
    proof: ContractProofData,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<ZKPEscrowClaimTransactionResult> {
    this.emitInit()

    const secret = Fr.fromString(zkpEscrowSecretStr)
    const initHash = Fr.fromString(initHashStr)
    const sender = AztecAddress.fromString(senderAddressStr)

    // Register sender
    await this.wallet.pxe.registerSender(sender)

    // Get artifact
    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.zkpEscrow)

    // Register contract using new pattern
    const zkpEscrowAddress = await this.registerPaylinkContract(
      secret,
      initHash,
      ZKP_ESCROW_CLASS_ID,
      artifact,
    )

    // Store for later use
    this.contractAddress = zkpEscrowAddress

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.zkpEscrow, zkpEscrowAddress)
    await this.tokenService.fetchTokenInformation(tokenAddressStr)

    console.log("zkpEscrowAddress: ", zkpEscrowAddress.toString())

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const zkpEscrowInstance = await ZKPEscrowContract.at(zkpEscrowAddress, artifact, this.wallet)

    // Extract proof inputs without committed_inputs
    const { committed_inputs, ...inputs } = proof

    const initFn = async () => {
      const interaction = zkpEscrowInstance.methods.claim(
        inputs,
        AztecAddress.fromString(tokenAddressStr),
      )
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
