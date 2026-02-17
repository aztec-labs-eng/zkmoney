import { TwitterTLSContract } from "../artifacts/TwitterTLS.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { TokenService } from "./TokenService.js"
import { Account } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { FieldLike } from "@aztec/aztec.js/abi"
import { ParsedHashingData } from "../twitter/att_verifier_parsing/src/types.js"

// TwitterTLS contract class ID
// TODO: Determine the actual class ID for Twitter TLS contract
const TWITTER_TLS_CLASS_ID = Fr.fromString(
  "0x09f047e5a3e6973e998688d40e276f6f1842ec0541fc5f68b4eef466d186d43b",
) // Placeholder

export type TwitterZKTLSAsset = {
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

/**
 * Twitter zkTLS attestation data structure
 * Matches the output from parseHashingData in twitter/att_verifier_parsing
 */
export interface TwitterAttestationData {
  publicKeyX: FieldLike
  publicKeyY: FieldLike
  hash: FieldLike
  signature: FieldLike
  requestUrl: FieldLike[]
  allowedUrl: FieldLike[]
  dataHash: FieldLike
  plainJsonResponse: FieldLike[]
  id: FieldLike
}

export interface TwitterZKTLSClaimTransactionResult {
  txPromise: Promise<{ txHash: string }>
  txHash: Promise<string>
}

export class TwitterZKTLSService extends ServiceBase {
  private contractService: ContractService = ContractService.getInstance()
  private sender: Account
  private tokenService: TokenService
  public contractAddress?: AztecAddress // Stored after claim registration

  constructor(wallet: ObsidionWallet, sender: Account, tokenService: TokenService) {
    super(wallet)
    this.sender = sender
    this.tokenService = tokenService
  }

  /**
   * Claim a payment using Twitter zkTLS attestation
   */
  public async claimPayment(
    secret: Fr,
    initHash: Fr,
    tokenAddress: AztecAddress,
    attestation: ParsedHashingData,
    recipient: Account,
    options?: MethodOptions,
  ): Promise<TwitterZKTLSClaimTransactionResult> {
    this.emitInit()

    // Get artifact
    const artifact = await this.contractService.getArtifactForContract(DEFAULT_CONTRACTS.twitterTLS)

    // Register contract using new pattern
    const twitterAddress = await this.registerPaylinkContract(
      secret,
      initHash,
      TWITTER_TLS_CLASS_ID,
      artifact,
    )

    // Store for later use
    this.contractAddress = twitterAddress

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.twitterTLS, twitterAddress)
    await this.tokenService.fetchTokenInformation(tokenAddress.toString())

    console.log("twitterAddress: ", twitterAddress.toString())

    const sendOptions = await this.getSendOptions(this.sender.getAddress(), options)

    const twitterInstance = await TwitterTLSContract.at(twitterAddress, artifact, this.wallet)

    const initFn = async () => {
      const interaction = twitterInstance.methods.claim(
        attestation.publicKeyX,
        attestation.publicKeyY,
        attestation.hash,
        attestation.signature,
        attestation.requestUrls[0] as (number | bigint)[],
        attestation.allowedUrls[0] as (number | bigint)[],
        attestation.dataHashes[0] as (number | bigint)[],
        attestation.plainJsonResponses[0] as (number | bigint)[],
        attestation.id as number | bigint,
        tokenAddress,
      )
      return { interaction }
    }

    const buildResult = ({ txHash }: Record<string, unknown>) => ({ txHash: txHash as string })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: { ...sendOptions, from: recipient.getAddress() },
      profile: options?.profile,
    })
  }
}
