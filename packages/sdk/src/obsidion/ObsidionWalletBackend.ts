import {
  SchnorrAccountContract,
  SchnorrAccountContractArtifact,
  SchnorrInitializerlessAccountContract,
  SchnorrInitializerlessAccountContractArtifact,
} from "@aztec-labs/accounts/schnorr"
import { AccountManager, ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { Account, Salt } from "@aztec-labs/aztec.js/account"
import { Fr, type Fq } from "@aztec-labs/aztec.js/fields"
import {
  deriveMasterIncomingViewingSecretKey,
  deriveMasterMessageSigningSecretKey,
} from "@aztec-labs/stdlib/keys"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  ObsidionWallet,
  readNetworkId,
  type CreateWalletOptions,
  type ObsidionWalletOptions,
} from "./ObsidionWallet.js"
import type { AlphaAuthProvider } from "./alpha/auth/AlphaAuthProvider.js"
import { ObsidionFeeJuicePaymentMethod } from "../feePaymentMethod/obsidion_feepayment_method.js"
import {
  createPXE,
  getPXEConfig,
  type PXE,
  type PXEConfig,
  type PXECreationOptions,
} from "@aztec-labs/pxe/server"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { SendInteractionOptions, WaitOpts } from "@aztec-labs/aztec.js/contracts"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"

export class ObsidionWalletBackend extends ObsidionWallet {
  public override readonly defaultWaitOpts: WaitOpts = {}

  private ownSponsorFPCAddress: AztecAddress | null = null

  constructor(pxe: PXE, node: AztecNode, networkId: string, walletOpts?: ObsidionWalletOptions) {
    super(pxe, node, networkId, walletOpts)
  }

  setOwnSponsorFPCAddress(address: AztecAddress): void {
    this.ownSponsorFPCAddress = address
  }

  static override async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
    walletOpts?: CreateWalletOptions,
  ): Promise<ObsidionWalletBackend> {
    const networkId = await readNetworkId(node, walletOpts)
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      autoSync: overridePXEConfig?.autoSync ?? false,
      ...overridePXEConfig,
    })
    pxeConfig.dataDirectory = pxeConfig.dataDirectory ?? `pxe-${networkId}`

    const pxe = await createPXE(node, pxeConfig, options)
    return new ObsidionWalletBackend(pxe, node, networkId, walletOpts)
  }

  override async getDefaultSendOptions(from: AztecAddress): Promise<SendInteractionOptions> {
    if (!this.ownSponsorFPCAddress) {
      throw new Error(
        "Own Sponsor FPC address not set. Call setOwnSponsorFPCAddress, or pass explicit fee " +
          "options to the send.",
      )
    }

    return {
      from,
      fee: {
        paymentMethod: new ObsidionFeeJuicePaymentMethod(
          this.ownSponsorFPCAddress,
          await this.getGasSettings(),
        ),
      },
    }
  }

  async createAdminAccount(
    secret: Fr,
    salt?: Salt,
    signingKey?: Fq,
    feePaymentMethod?: FeePaymentMethod,
    initializerless = false,
  ): Promise<{ manager: AccountManager; account: Account }> {
    const sk = signingKey ?? deriveMasterIncomingViewingSecretKey(secret)
    const contract = initializerless
      ? new SchnorrInitializerlessAccountContract(sk)
      : new SchnorrAccountContract(sk)
    const artifact = initializerless
      ? SchnorrInitializerlessAccountContractArtifact
      : SchnorrAccountContractArtifact
    const accountSalt = salt ?? Fr.random()

    const accountManager = await AccountManager.create(this, secret, contract, {
      salt: accountSalt,
    })
    const instance = accountManager.getInstance()

    await this.registerContract(instance, artifact, accountManager.getSecretKey())

    const completeAddress = await accountManager.getCompleteAddress()
    const account = accountManager.getAccountContract().getAccount(completeAddress) as Account
    this.addAccount(account.getAddress(), account, "schnorr")

    if (initializerless) {
      const constructorAbi = artifact.functions.find((f) => f.name === "constructor")
      if (!constructorAbi) {
        throw new Error(
          "SchnorrInitializerlessAccount artifact is missing its `constructor` utility",
        )
      }
      const { x, y } = await contract.getSigningPublicKey()
      const seedCapsule = new ContractFunctionInteraction(this, instance.address, constructorAbi, [
        x,
        y,
      ])
      await seedCapsule.simulate({ from: instance.address })
      return { manager: accountManager, account }
    }

    const contractMetadata = await this.getContractMetadata(account.getAddress())

    if (contractMetadata.initializationStatus !== ContractInitializationStatus.INITIALIZED) {
      console.log("Deploying admin account...")
      const deployMethod = await accountManager.getDeployMethod()

      const sendOptions = {
        from: NO_FROM,
        universalDeploy: true,
        contractAddressSalt: new Fr(accountSalt),
        fee: {
          paymentMethod: feePaymentMethod,
          gasSettings: await this.getGasSettings(),
        },
      }
      const { contract } = await deployMethod.send(sendOptions)
      console.log(`Admin account deployed: ${contract.address}`)
    } else {
      console.log("Admin account already initialized on-chain, skipping deployment")
    }

    return { manager: accountManager, account }
  }

  async getAdminAccount(secret: Fr, salt: Salt, signingKey?: Fq): Promise<Account> {
    const sk = signingKey ?? deriveMasterIncomingViewingSecretKey(secret)
    const contract = new SchnorrAccountContract(sk)

    const accountManager = await AccountManager.create(this, secret, contract, { salt })
    const instance = accountManager.getInstance()

    await this.registerContract(
      instance,
      SchnorrAccountContractArtifact,
      accountManager.getSecretKey(),
    )

    const account = await accountManager.getAccount()
    this.addAccount(account.getAddress(), account, "schnorr")

    return account
  }

  override async createObsidionAccount(
    _secretKey: Fr,
    _authProvider: AlphaAuthProvider,
  ): Promise<never> {
    throw new Error(
      "createObsidionAccount is not implemented in backend wallet. " +
        "Use createAdminAccount() for deployer/admin accounts instead.",
    )
  }
}

export async function getDeployAdminAccount(
  wallet: ObsidionWalletBackend,
  secret: Fr,
): Promise<Account> {
  const { account } = await wallet.createAdminAccount(
    secret,
    Fr.ZERO,
    deriveMasterMessageSigningSecretKey(secret),
    undefined,
    true,
  )
  return account
}
