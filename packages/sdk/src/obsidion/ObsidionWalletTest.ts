import {
  SchnorrAccountContract,
  SchnorrInitializerlessAccountContract,
  SchnorrInitializerlessAccountContractArtifact,
} from "@aztec-labs/accounts/schnorr"
import { EcdsaKAccountContract, EcdsaRAccountContract } from "@aztec-labs/accounts/ecdsa"
import { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
import { AccountManager, type SendOptions } from "@aztec-labs/aztec.js/wallet"
import type { Account, AccountContract, Salt } from "@aztec-labs/aztec.js/account"
import type { Fr, Fq } from "@aztec-labs/aztec.js/fields"
import { deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import {
  type ExecutionPayload,
  type OffchainEffect,
  type ProvingStats,
  Tx,
  type TxHash,
  type TxReceipt,
} from "@aztec-labs/stdlib/tx"
import {
  type AlphaAccountType,
  type FeePaymentOptions,
  ObsidionWallet,
  readNetworkId,
  type CreateWalletOptions,
  type ObsidionWalletOptions,
} from "./ObsidionWallet.js"
import { proveTxWithProgress } from "./proving-progress-helpers.js"
import { type AztecNode } from "@aztec-labs/aztec.js/node"
import type { Pace } from "@obsidion/core/cadence"
import { waitForTx } from "../utils/waitForTx.js"
import {
  NO_WAIT,
  type NoWait,
  type SendInteractionOptions,
  type WaitOpts,
} from "@aztec-labs/aztec.js/contracts"
import { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import {
  getPXEConfig,
  type PXE,
  type PXEConfig,
  type PXECreationOptions,
} from "@aztec-labs/pxe/server"
import { getSponsoredFeePaymentMethod } from "../feePaymentMethod/sponsored_fpc.js"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { AccountFeePaymentMethodOptions } from "@aztec-labs/entrypoints/account"
import type { CompleteFeeOptionsConfig, FeeOptions } from "@aztec-labs/wallet-sdk/base-wallet"
import { inspect } from "util"
import { SimulationError } from "@aztec-labs/stdlib/errors"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { DEFAULT_CONTRACTS, type ContractName } from "@obsidion/contracts"

type SchnorrTestAccountType = "schnorr" | "schnorr_initializerless"

export function pxeDataDirectory(name: string): string {
  const root = process.env.PXE_DATA_ROOT
  return root && !name.startsWith("/") ? `${root}/${name}` : name
}

export class ObsidionWalletTest extends ObsidionWallet {
  public override readonly defaultWaitOpts: WaitOpts = {}

  constructor(pxe: PXE, node: AztecNode, networkId: string, walletOpts?: ObsidionWalletOptions) {
    super(pxe, node, networkId, walletOpts)
  }

  protected override async getAccountArtifact(): Promise<ContractArtifact> {
    return this.contractService.getArtifactForContract(this.getAccountContractName())
  }

  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlphaTest
  }

  async setAccounts(accounts: Account[], type?: AlphaAccountType) {
    for (const account of accounts) {
      const effectiveType: AlphaAccountType =
        type ?? (account instanceof ObsidionAccount ? "alpha" : "schnorr")
      this.addAccount(account.getAddress(), account, effectiveType)
    }
  }

  static async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
    walletOpts?: CreateWalletOptions,
  ): Promise<ObsidionWalletTest> {
    const networkId = await readNetworkId(node, walletOpts)
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      autoSync: overridePXEConfig?.autoSync ?? false,
      ...overridePXEConfig,
    })
    pxeConfig.dataDirectory = pxeDataDirectory(pxeConfig.dataDirectory ?? `pxe-${networkId}`)

    const pxe = await (await import("@aztec-labs/pxe/server")).createPXE(node, pxeConfig, options)
    return new ObsidionWalletTest(pxe, node, networkId, walletOpts)
  }

  async createSchnorrAccount(
    secret: Fr,
    salt: Salt,
    signingKey?: Fq,
    accountType: SchnorrTestAccountType = "schnorr",
  ): Promise<AccountManager> {
    const sk = signingKey ?? deriveMasterIncomingViewingSecretKey(secret)
    if (accountType === "schnorr_initializerless") {
      const contract = new SchnorrInitializerlessAccountContract(sk)
      const accountManager = await AccountManager.create(this, secret, contract, { salt })
      const instance = await accountManager.getInstance()

      await this.registerContract(
        instance,
        SchnorrInitializerlessAccountContractArtifact,
        accountManager.getSecretKey(),
      )

      const completeAddress = await accountManager.getCompleteAddress()
      const account = contract.getAccount(completeAddress)
      this.addAccount(account.getAddress(), account, "schnorr")

      const constructorAbi = SchnorrInitializerlessAccountContractArtifact.functions.find(
        (fn) => fn.name === "constructor",
      )
      if (!constructorAbi) {
        throw new Error("SchnorrInitializerlessAccount artifact is missing its constructor utility")
      }
      const { x, y } = await contract.getSigningPublicKey()
      await new ContractFunctionInteraction(this, instance.address, constructorAbi, [
        x,
        y,
      ]).simulate({
        from: instance.address,
      })

      return accountManager
    }

    const contract = new SchnorrAccountContract(sk)
    return await this.createTestAccountInternal(secret, salt, contract, "schnorr")
  }

  async createECDSAKAccount(secret: Fr, salt: Salt, signingKey: Buffer): Promise<AccountManager> {
    const contract = new EcdsaKAccountContract(signingKey)
    return await this.createTestAccountInternal(secret, salt, contract, "ecdsasecp256k1")
  }

  async createECDSARAccount(secret: Fr, salt: Salt, signingKey: Buffer): Promise<AccountManager> {
    const contract = new EcdsaRAccountContract(signingKey)
    return await this.createTestAccountInternal(secret, salt, contract, "ecdsasecp256r1")
  }

  private async createTestAccountInternal(
    secret: Fr,
    salt: Salt,
    contract: AccountContract,
    type: AlphaAccountType,
  ): Promise<AccountManager> {
    const accountManager = await AccountManager.create(this, secret, contract, { salt })
    const instance = await accountManager.getInstance()
    const artifact = await accountManager.getAccountContract().getContractArtifact()
    await this.registerContract(instance, artifact, accountManager.getSecretKey())
    this.addAccount(accountManager.address, await accountManager.getAccount(), type)
    return accountManager
  }

  override async getDefaultSendOptions(
    from: AztecAddress,
    options?: FeePaymentOptions,
  ): Promise<SendInteractionOptions> {
    if (options) {
      return await super.getDefaultSendOptions(from, options)
    }

    return {
      from,
      fee: {
        paymentMethod: await getSponsoredFeePaymentMethod(this.pxe),
        gasSettings: await this.getGasSettings(),
      },
    }
  }

  protected override async completeFeeOptions(
    config: CompleteFeeOptionsConfig,
  ): Promise<FeeOptions> {
    if (!config.feePayer) {
      const sponsoredPaymentMethod = await getSponsoredFeePaymentMethod(this.pxe)
      const maxFeesPerGas =
        config.gasSettings?.maxFeesPerGas ?? (await this.getGasSettings()).maxFeesPerGas
      const { txsLimits } = await this.node.getNodeInfo()
      const fullGasSettings = GasSettings.fallback({
        ...config.gasSettings,
        maxFeesPerGas,
        gasLimits: config.gasSettings?.gasLimits ?? Gas.from(txsLimits.gas),
      })

      return {
        gasSettings: fullGasSettings,
        walletFeePaymentMethod: sponsoredPaymentMethod,
        accountFeePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
      }
    }

    return super.completeFeeOptions(config)
  }

  async proveTx(exec: ExecutionPayload, opts: SendOptions): Promise<ProvenTx> {
    const fee = await this.completeFeeOptions({
      from: opts.from,
      feePayer: exec.feePayer,
      gasSettings: opts.fee?.gasSettings,
    })
    const txRequest = await this.createTxExecutionRequestFromPayloadAndFee(exec, opts.from, fee)
    const { value: txProvingResult } = await this.atAnchor(
      () =>
        proveTxWithProgress(this.pxe, txRequest, {
          scopes: this.scopesFrom(opts.from, opts.additionalScopes ?? [], opts.sendMessagesAs),
          senderForTags: this.senderForTagsFrom(opts.from, opts.sendMessagesAs),
        }),
      { fresh: true },
    )
    return new ProvenTx(
      this.aztecNode,
      this.pace,
      await txProvingResult.toTx(),
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
    )
  }

  async stop(): Promise<void> {
    await this.pxe.stop()
  }
}

export type ProvenTxSendOpts = {
  wait?: NoWait | WaitOpts
}

export type ProvenTxSendReturn<T extends NoWait | WaitOpts | undefined> = T extends NoWait
  ? TxHash
  : TxReceipt

export class ProvenTx extends Tx {
  constructor(
    private node: AztecNode,
    private pace: Pick<Pace, "wait" | "mark">,
    tx: Tx,
    public offchainEffects: OffchainEffect[],
    public stats?: ProvingStats,
  ) {
    super(
      tx.getTxHash(),
      tx.data,
      tx.chonkProof,
      tx.contractClassLogFields,
      tx.publicFunctionCalldata,
    )
  }

  send(options?: Omit<ProvenTxSendOpts, "wait">): Promise<TxReceipt>
  send<W extends ProvenTxSendOpts["wait"]>(
    options: ProvenTxSendOpts & { wait: W },
  ): Promise<ProvenTxSendReturn<W>>
  async send(options?: ProvenTxSendOpts): Promise<TxHash | TxReceipt> {
    const txHash = this.getTxHash()
    await this.node.sendTx(this).catch((err) => {
      throw this.contextualizeError(err, inspect(this))
    })

    if (options?.wait === NO_WAIT) {
      return txHash
    }

    const waitOpts = typeof options?.wait === "object" ? options.wait : undefined
    return await waitForTx(this.node, txHash, waitOpts, this.pace)
  }

  private contextualizeError(err: Error, ...context: string[]): Error {
    let contextStr = ""
    if (context.length > 0) {
      contextStr = `\nContext:\n${context.join("\n")}`
    }
    if (err instanceof SimulationError) {
      err.setAztecContext(contextStr)
    }
    return err
  }
}
