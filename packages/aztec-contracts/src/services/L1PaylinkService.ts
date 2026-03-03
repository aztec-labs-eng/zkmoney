import { Account } from "@aztec/aztec.js/account"
import { FieldLike } from "@aztec/aztec.js/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Contract, ContractBase } from "@aztec/aztec.js/contracts"
import { TxHash } from "@aztec/stdlib/tx"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ServiceBase } from "./ServiceBase.js"
import { TokenService } from "./TokenService.js"
import { ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { ContractName } from "./contractService/types.js"
import { PaylinkProcessorFactory } from "./paylink/PaylinkProcessorFactory.js"
import { PaylinkConstructorArgs } from "./paylink/processors/BasePaylinkProcessor.js"
import { CommitmentInput, ClaimInput } from "./paylink/types.js"
import { L1PayToEmailService, type L1EmailBridgeParams } from "./L1PayToEmailService.js"
import { L1TwitterZKTLSService, type L1TwitterBridgeParams } from "./L1TwitterZKTLSService.js"
import { PaylinkStorageClient } from "./PaylinkStorageClient.js"
import { PaylinkService, type PaylinkParams } from "./PaylinkService.js"
import { EthAddress } from "@aztec/aztec.js/addresses"

export type L1PaylinkType = "l1_email" | "l1_twitter"

export interface L1BridgeParams {
  tokenBridgeAddress: AztecAddress
  l1ChainId: bigint
  l1Recipient: EthAddress
  portal: EthAddress
}

/**
 * Maps L1PaylinkType to the internal factory contract name key
 */
function getFactoryKey(type: L1PaylinkType): ContractName {
  switch (type) {
    case "l1_email":
      return DEFAULT_CONTRACTS.sendToEmail
    case "l1_twitter":
      return DEFAULT_CONTRACTS.twitterTLS
    default:
      throw new Error(`Unknown L1 paylink type: ${type}`)
  }
}

export class L1PaylinkService extends ServiceBase {
  private sender: Account
  private tokenService: TokenService
  private contractService: ContractService
  private registryAddress?: AztecAddress
  private storageClient: PaylinkStorageClient

  constructor(
    wallet: ObsidionWallet,
    sender: Account,
    tokenService: TokenService,
    contractService: ContractService,
    registryAddress?: AztecAddress,
    storageClient?: PaylinkStorageClient,
  ) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
    this.contractService = contractService
    this.registryAddress = registryAddress
    this.storageClient = storageClient || new PaylinkStorageClient()
  }

  /**
   * Compute commitment hash for a given L1 paylink type
   */
  public async computeCommitmentHash(
    type: L1PaylinkType,
    input: CommitmentInput,
  ): Promise<FieldLike> {
    const processor = PaylinkProcessorFactory.create(getFactoryKey(type))
    return processor.computeCommitmentHash(input)
  }

  /**
   * Get the L1 contract name for a given paylink type
   */
  public getL1ContractName(type: L1PaylinkType): ContractName {
    const processor = PaylinkProcessorFactory.create(getFactoryKey(type))
    return processor.getL1ContractName()
  }

  /**
   * Get constructor arguments for a given L1 paylink type
   */
  public getConstructorArgs(type: L1PaylinkType, args: PaylinkConstructorArgs): unknown[] {
    const processor = PaylinkProcessorFactory.create(getFactoryKey(type))
    return processor.getConstructorArgs(args)
  }

  /**
   * Prepare claim inputs for a given L1 paylink type
   */
  public async prepareClaimInputs(type: L1PaylinkType, proof: ClaimInput): Promise<unknown> {
    const processor = PaylinkProcessorFactory.create(getFactoryKey(type))
    return processor.prepareClaimInputs(proof)
  }

  /**
   * Compute the paylink contract address for an L1 paylink type.
   * Loads the correct L1 artifact via getL1ContractName().
   */
  public async computePaylinkAddress(
    type: L1PaylinkType,
    secret: Fr,
    initHash: Fr,
    deployer: AztecAddress = AztecAddress.ZERO,
  ): Promise<AztecAddress> {
    const contractName = this.getL1ContractName(type)
    const artifact = await this.contractService.getArtifactForContract(contractName)

    // Reuse base class registerPaylinkContract pattern
    return this.registerPaylinkContract(secret, initHash, artifact)
  }

  /**
   * Get the appropriate L1 claim service for a paylink type
   */
  private getClaimService(
    type: L1PaylinkType,
    bridgeParams: L1BridgeParams,
  ): L1PayToEmailService | L1TwitterZKTLSService {
    switch (type) {
      case "l1_email":
        if (!this.registryAddress) {
          throw new Error("Registry address is required for L1 email paylinks")
        }
        return new L1PayToEmailService(
          this.wallet,
          this.sender,
          this.tokenService,
          this.registryAddress,
          bridgeParams as L1EmailBridgeParams,
        )

      case "l1_twitter":
        return new L1TwitterZKTLSService(
          this.wallet,
          this.sender,
          bridgeParams as L1TwitterBridgeParams,
        )

      default:
        throw new Error(`Unsupported L1 paylink type: ${type}`)
    }
  }

  /**
   * Claim an L1 paylink by routing to the appropriate L1 service based on type.
   * Follows the same pattern as PaylinkService.claimPaylink() but with bridge params.
   */
  public async claimPaylink(
    type: L1PaylinkType,
    claimParams: PaylinkParams,
    proof: ClaimInput,
    tokenAddress: AztecAddress,
    bridgeParams: L1BridgeParams,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: import("@aztec/aztec.js/tx").TxReceipt }>
    txHash: Promise<string>
  }> {
    // Get L1 contract name for this type
    const contractName = this.getL1ContractName(type)
    const artifact = await this.contractService.getArtifactForContract(contractName)

    // Register the contract to get its address
    const contractAddress = await this.registerPaylinkContract(
      claimParams.secret,
      claimParams.initHash,
      artifact,
    )

    // Create ContractBase instance
    const contractInstance = Contract.at(contractAddress, artifact, this.wallet)

    // Consume the note first
    const paylinkService = new PaylinkService(
      this.wallet,
      this.sender,
      this.tokenService,
      this.contractService,
      this.registryAddress,
      this.storageClient,
    )
    await paylinkService.consumeNote(
      contractInstance,
      claimParams.ciphertext,
      new TxHash(Fr.fromString(claimParams.txHash)),
    )

    await this.tokenService.fetchTokenInformation(tokenAddress.toString())

    // Prepare the proof data using the processor
    const preparedProof = await this.prepareClaimInputs(type, proof)

    // Get the appropriate L1 service and call claimPayment
    const service = this.getClaimService(type, bridgeParams)

    const options = this.wallet.getDefaultSendOptions(this.sender.getAddress())

    const result = await service.claimPayment(
      contractInstance,
      tokenAddress,
      preparedProof as any,
      this.sender,
      options,
    )

    return result
  }
}
