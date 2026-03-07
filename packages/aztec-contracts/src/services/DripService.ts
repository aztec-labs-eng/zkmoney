import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { Visibility } from "../utils/index.js"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { ContractName, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { DripperContract } from "../artifacts/index.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { TokenService } from "./TokenService.js"

export class DripService extends ServiceContractBase {
  private tokenService: TokenService

  private constructor(
    wallet: ObsidionWallet,
    public account: Account,
    tokenService: TokenService,
  ) {
    super(DEFAULT_CONTRACTS.tokenDripper, wallet)
    this.tokenService = tokenService
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenService: TokenService,
  ): Promise<DripService> {
    const service = new DripService(wallet, account, tokenService)
    await service.ensureContractsRegistered()
    return service
  }

  public async dripToken(
    amount: string,
    destinationView: Visibility,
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

    const dripperContract = (await this.getContract()) as DripperContract

    const tokenAddress = this.tokenService.tokenAddress
    if (!tokenAddress) {
      throw new Error("Token not deployed or address not set")
    }

    const rawAmount = await this.tokenService.parseAmount(amount)
    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    this.emitInit()

    const initFn = async () => {
      const methodName =
        destinationView === Visibility.PUBLIC ? "drip_to_public" : "drip_to_private"
      const interaction = dripperContract.methods[methodName](tokenAddress, rawAmount)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async deployDripper(
    options?: MethodOptions<{
      deployerAccount?: Account
    }>,
  ): Promise<DripperContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account

    const dripperArtifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.tokenDripper,
    )

    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    const deployMethod = DripperContract.deploy(this.wallet, dripperArtifact)

    if (options?.profile) {
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const dripper = await deployMethod.send({
      ...sendOptions,
      contractAddressSalt: Fr.random(),
      universalDeploy: true,
    })

    this.contractAddress = dripper.address
    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.tokenDripper, dripper.address)

    return dripper
  }
}
