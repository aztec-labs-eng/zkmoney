import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { Capsule } from "@aztec/stdlib/tx"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { DEFAULT_CONTRACTS } from "./contractService/index.js"
import { ObsidionTokenBridgeContract } from "../artifacts/index.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { TokenService } from "./TokenService.js"

export class TokenBridgeService extends ServiceContractBase {
  private tokenService: TokenService

  private constructor(wallet: ObsidionWallet, public account: Account, tokenService: TokenService) {
    super(DEFAULT_CONTRACTS.obsidionTokenBridge, wallet)
    this.tokenService = tokenService
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenService: TokenService,
  ): Promise<TokenBridgeService> {
    const service = new TokenBridgeService(wallet, account, tokenService)
    return service
  }

  public async setToken(
    tokenAddress: AztecAddress,
    options?: MethodOptions<{
      userAccount?: Account
    }>,
  ) {
    await this.ensureContractsRegistered()
    const userAccount = options?.userAccount ?? this.account
    const bridgeContract = (await this.getContract()) as ObsidionTokenBridgeContract
    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)
    await bridgeContract.methods.set_token(tokenAddress).send(sendOptions)
  }

  public async dripToken(
    amount: string,
    options?: MethodOptions<{
      userAccount?: Account
    }>,
  ) {
    await this.ensureContractsRegistered()

    const numAmount = Number(amount)
    if (isNaN(numAmount) || numAmount <= 0) {
      throw new Error("Drip amount must be greater than zero")
    }

    const userAccount = options?.userAccount ?? this.account

    const bridgeContract = (await this.getContract()) as ObsidionTokenBridgeContract

    const rawAmount = await this.tokenService.parseAmount(amount)
    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    this.emitInit()

    const initFn = async () => {
      const interaction = bridgeContract.methods.drip_to_private(rawAmount)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Exit tokens from L2 private balance to L1.
   * Burns tokens on L2 and emits an L2→L1 message for withdrawal on L1.
   */
  public async exitToL1Private(
    l1Recipient: EthAddress,
    amount: string,
    options?: MethodOptions<{
      userAccount?: Account
      useRawAmount?: boolean
    }>,
  ) {
    await this.ensureContractsRegistered()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const bridgeContract = (await this.getContract()) as ObsidionTokenBridgeContract
    const rawAmount = useRawAmount ? BigInt(amount) : await this.tokenService.parseAmount(amount)

    // Build burn capsule for change-note SenderEvent
    const noteRandomness = Fr.random()
    const { capsuleData } = await this.tokenService.buildBurnCapsule({
      amount: rawAmount,
      noteRandomness,
    })
    const tokenAddress = this.tokenService.tokenAddress
    const burnCapsule = new Capsule(tokenAddress, noteRandomness, capsuleData)

    // Create authwit: bridge calls burn_private on token from user
    const authwit = await this.tokenService.constructBurnCallAuthwit(
      userAccount.getAddress(),
      rawAmount,
      bridgeContract.address,
      noteRandomness,
    )

    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)
    sendOptions.capsules = [...(sendOptions.capsules ?? []), burnCapsule]
    sendOptions.authWitnesses = [...(sendOptions.authWitnesses ?? []), authwit]

    this.emitInit()

    const humanReadableAmount = await this.tokenService.formatAmount(rawAmount)

    const initFn = async () => {
      const interaction = bridgeContract.methods.exit_to_l1_private(
        l1Recipient,
        rawAmount,
        0, // authwit nonce
        noteRandomness,
      )
      return { interaction, amount: rawAmount, humanReadableAmount }
    }

    const buildResult = ({
      txHash,
      amount,
      humanReadableAmount,
    }: {
      txHash: string
      amount: bigint
      humanReadableAmount: string
    }) => ({
      txHash,
      amount,
      humanReadableAmount,
      l1Recipient: l1Recipient.toString(),
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async deployBridge(
    admin: AztecAddress,
    portal: EthAddress,
    l1ChainId: bigint,
    options?: MethodOptions<{
      deployerAccount?: Account
    }>,
  ): Promise<ObsidionTokenBridgeContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account

    const bridgeArtifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionTokenBridge,
    )

    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    const deployMethod = ObsidionTokenBridgeContract.deploy(
      this.wallet,
      bridgeArtifact,
      admin,
      portal,
      l1ChainId,
    )

    if (options?.profile) {
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const bridge = await deployMethod.send({
      ...sendOptions,
      contractAddressSalt: Fr.random(),
      universalDeploy: true,
    })

    this.contractAddress = bridge.address
    await this.contractService.setContractAddress(
      DEFAULT_CONTRACTS.obsidionTokenBridge,
      bridge.address,
    )

    return bridge
  }
}
