/**
 * The card Vault's transactions, sent through the wallet's real account and PXE (design §4). An account that
 * signs with the passkey is the Vault's controller. Calls that spend Vault tokens (`withdraw`, `complete_exit`,
 * `repay`) ride the same TEE choreography as a paylink escrow's claim, because the Oxide token's `transfer` needs
 * the enclave's signature on the Vault's notes.
 */
import {
  BatchCall,
  Contract,
  NO_WAIT,
  type ContractFunctionInteraction,
} from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxHash, type Capsule } from "@aztec-labs/stdlib/tx"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { registerPaylinkContractWithKeys } from "../services/paylink/escrow/paylinkKeys.js"
import { waitForTx } from "../utils/waitForTx.js"
import { ServiceBase } from "../services/ServiceBase.js"
import type { TokenService } from "../services/token/TokenService.js"
import { buildTeeOperation, type BuildTeeOperationSendOpts } from "../services/tee/teeOperation.js"
import type { Operation } from "../oxide/index.js"
import {
  deriveCardVault,
  makeCardVaultSpendMetadataResolver,
  readCardVaultState,
  type CardVault,
  type CardVaultConfig,
  type CardVaultState,
} from "./cardVault.js"
import {
  claimMessage,
  k1KeyHash,
  recoveryMessage,
  signK1,
  type K1PublicKey,
  type K1Signature,
} from "./cardCrypto.js"

/** A co-signature from the Co-signer service: its public key, its signature and its time window. */
export interface CoSignature {
  publicKey: K1PublicKey
  signature: K1Signature
  /** Unix seconds: the time the Co-signer signed (`at`) and the time the signature stops working. */
  at: bigint
  expiry: bigint
}

/** A fast withdrawal's co-signature also carries the nonce of its `withdrawals` row. */
export interface WithdrawCoSignature extends CoSignature {
  nonce: Fr
}

const ZERO_KEY: K1PublicKey = { x: [0n, 0n], y: [0n, 0n] }
const ZERO_SIGNATURE: K1Signature = { r_hi: 0n, r_lo: 0n, s_hi: 0n, s_lo: 0n }

/** What the service needs beside the wallet. */
export interface CardVaultServiceDeps {
  config: CardVaultConfig
  /** The account that controls each Vault: the one signed in on this wallet. */
  account: AztecAddress
  /** Reads the token contract and balances. */
  tokenService: TokenService
  /** The enclave signer: only the spending calls use it. */
  teeSigner?: RegisteredTeeSigner
  /**
   * Sends `amount` (token base units) from the account to `to`: the wallet's own token transfer, with its
   * spend-metadata resolver. A deposit to a Vault is this transfer.
   */
  sendToken(to: AztecAddress, amount: bigint): Promise<{ txHash: string }>
  /**
   * The fee options of a Vault transaction. Absent: the wallet's default send options (the account pays).
   * A network where users hold no fee juice supplies the sponsored rail here.
   */
  fee?(): Promise<SendInteractionOptions["fee"]>
  /** Called with each tx hash as the wallet submits it. */
  onSent?(label: string, txHash: string): void
}

export interface CardVaultTxResult {
  txHash: string
}

const label = (s: string) => s

export class CardVaultService extends ServiceBase {
  private readonly config: CardVaultConfig
  private readonly account: AztecAddress
  private readonly tokenService: TokenService
  private readonly deps: CardVaultServiceDeps

  constructor(wallet: ObsidionWallet, deps: CardVaultServiceDeps) {
    super(wallet, deps.teeSigner)
    this.deps = deps
    this.config = deps.config
    this.account = deps.account
    this.tokenService = deps.tokenService
  }

  /** The Vault at `index` for this master secret. */
  derive(msk: Fr, index: number): Promise<CardVault> {
    return deriveCardVault(msk, index, this.config)
  }

  /**
   * Registers the Vault's instance and its keys in this PXE, so the PXE syncs its notes and the wallet can
   * run its private functions. Safe to repeat.
   */
  async register(vault: CardVault): Promise<void> {
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance: vault.instance,
      artifact: this.config.artifact,
      keyMaterial: {
        publicKeys: vault.publicKeys,
        secretKey: vault.secretKey,
        fallbackKeyHash: vault.publicKeys.fbpkMHash,
      },
    })
  }

  /** The Vault's notes as the PXE holds them now. */
  state(vault: CardVault): Promise<CardVaultState> {
    return readCardVaultState(this.wallet, vault, this.config.artifact)
  }

  /** The tokens the Vault holds, from the token's private balance of the Vault address. */
  async tokenBalance(vault: CardVault): Promise<bigint> {
    const token = await this.tokenService.getTokenContract()
    const { result } = await token.methods.balance_of!(vault.address).simulate({
      from: this.account,
      additionalScopes: [vault.address],
    })
    return BigInt(result.toString())
  }

  /**
   * Finds the Vaults of this master secret by index (SFR 23, UFR 21): derives index 0, 1, ..., registers each,
   * syncs and reads it. It stops after `gap` empty indexes in a row, since Vaults take indexes in order.
   */
  async discover(msk: Fr, opts: { gap?: number; max?: number } = {}): Promise<CardVault[]> {
    const gap = opts.gap ?? 1
    const max = opts.max ?? 16
    const found: CardVault[] = []
    let empty = 0
    for (let index = 0; index < max && empty < gap; index++) {
      const vault = await this.derive(msk, index)
      await this.register(vault)
      const state = await this.state(vault)
      if (state.deployed) {
        found.push(vault)
        empty = 0
      } else {
        empty++
      }
    }
    return found
  }

  /** Deploys the Vault, privately: the account becomes its controller. No class or instance is published. */
  async deploy(vault: CardVault): Promise<CardVaultTxResult> {
    await this.register(vault)
    const deploy = Contract.deploy(
      this.wallet,
      this.config.artifact,
      vault.constructorArgs,
      "constructor",
      { salt: vault.instance.salt, publicKeys: vault.publicKeys, universalDeploy: true },
    )
    // The deploy must land on the address the wallet derived: a mismatch means the artifact or the args differ.
    const instance = await deploy.getInstance()
    if (!instance.address.equals(vault.address)) {
      throw new Error(
        `the Vault deploys to ${instance.address.toString()}, not the derived ${vault.address.toString()}`,
      )
    }
    const base = await this.wallet.getDefaultSendOptions(this.account)
    const sent = await deploy.send({
      from: this.account,
      fee: (await this.deps.fee?.()) ?? base.fee,
      additionalScopes: [vault.address],
      skipClassPublication: true,
      skipInstancePublication: true,
      // `register` above put the instance and its keys in the PXE.
      skipRegistration: true,
      wait: NO_WAIT,
    })
    const txHash = sent.txHash.toString()
    this.deps.onSent?.(label("deploy"), txHash)
    await this.waitMined(txHash)
    return { txHash }
  }

  /**
   * Sets the Vault's first controller to the account. The recovery key signs `(vault, controller, expiry)`, so only
   * the holder of the master secret can claim a Vault, however early another caller sent the constructor. It works
   * once. `expiry` is Unix seconds and also bounds the transaction.
   */
  async claim(vault: CardVault, expiry: bigint): Promise<CardVaultTxResult> {
    const message = await claimMessage({
      vault: vault.address.toField(),
      controller: this.account.toField(),
      expiry,
    })
    const signature = signK1(vault.recovery.secretKey, message)
    return this.sendPlain(vault, "claim", [
      this.account,
      expiry,
      vault.recovery.publicKey.x,
      vault.recovery.publicKey.y,
      signature,
    ])
  }

  /**
   * Claims a deployed Vault that has no controller yet, such as after a crash between the deploy and the claim.
   * Returns the claim's result, or undefined when there was nothing to claim.
   */
  async claimIfNeeded(vault: CardVault, expiry: bigint): Promise<CardVaultTxResult | undefined> {
    const state = await this.state(vault)
    return state.deployed && !state.claimed ? this.claim(vault, expiry) : undefined
  }

  /** The deposit: one Oxide token transfer to the Vault address (UFR 6). */
  async deposit(vault: CardVault, amount: bigint): Promise<CardVaultTxResult> {
    const sent = await this.deps.sendToken(vault.address, amount)
    this.deps.onSent?.(label("deposit"), sent.txHash)
    return sent
  }

  /** `add_card` with a co-signature: the card is active from the co-signed time (SFR 9). */
  addCard(vault: CardVault, cardHash: Fr, cosig: CoSignature): Promise<CardVaultTxResult> {
    return this.sendPlain(vault, "add_card", [
      cardHash,
      true,
      cosig.at,
      cosig.expiry,
      cosig.publicKey.x,
      cosig.publicKey.y,
      cosig.signature,
    ])
  }

  /** `add_card` with no co-signature: a direct Vault change, active after the user change delay. */
  addCardDirect(vault: CardVault, cardHash: Fr): Promise<CardVaultTxResult> {
    return this.sendPlain(vault, "add_card", [
      cardHash,
      false,
      0n,
      0n,
      ZERO_KEY.x,
      ZERO_KEY.y,
      ZERO_SIGNATURE,
    ])
  }

  /** `end_card`, co-signed: the card takes no new debit from the co-signed time. */
  endCard(vault: CardVault, cardHash: Fr, cosig: CoSignature): Promise<CardVaultTxResult> {
    return this.sendPlain(vault, "end_card", [
      cardHash,
      true,
      cosig.at,
      cosig.expiry,
      cosig.publicKey.x,
      cosig.publicKey.y,
      cosig.signature,
    ])
  }

  /** Replaces a card in one transaction: `end_card(old)` and `add_card(new)`, both co-signed (UFR 14). */
  async replaceCard(
    vault: CardVault,
    oldCardHash: Fr,
    newCardHash: Fr,
    cosigs: { end: CoSignature; add: CoSignature },
  ): Promise<CardVaultTxResult> {
    const contract = this.contract(vault)
    const calls = [
      contract.methods.end_card!(
        oldCardHash,
        true,
        cosigs.end.at,
        cosigs.end.expiry,
        cosigs.end.publicKey.x,
        cosigs.end.publicKey.y,
        cosigs.end.signature,
      ),
      contract.methods.add_card!(
        newCardHash,
        true,
        cosigs.add.at,
        cosigs.add.expiry,
        cosigs.add.publicKey.x,
        cosigs.add.publicKey.y,
        cosigs.add.signature,
      ),
    ]
    return this.sendInteraction(vault, "replace_card", new BatchCall(this.wallet, calls))
  }

  /** `set_caps`: the new caps apply after the user change delay (UFR 13). */
  setCaps(vault: CardVault, caps: { txn: bigint; day: bigint }): Promise<CardVaultTxResult> {
    return this.sendPlain(vault, "set_caps", [caps.txn, caps.day])
  }

  /** `set_controller` by the current controller. The change applies after the user change delay. */
  setController(vault: CardVault, newController: AztecAddress): Promise<CardVaultTxResult> {
    return this.sendPlain(vault, "set_controller", [
      newController,
      false,
      0n,
      ZERO_KEY.x,
      ZERO_KEY.y,
      ZERO_SIGNATURE,
    ])
  }

  /**
   * `set_controller` by the recovery key, for a user who has lost the old passkey (UFR 21). The signature
   * covers the Vault, the new controller and an expiry, and works once.
   */
  async setControllerByRecovery(
    vault: CardVault,
    newController: AztecAddress,
    expiry: bigint,
  ): Promise<CardVaultTxResult> {
    const message = await recoveryMessage({
      vault: vault.address.toField(),
      newController: newController.toField(),
      expiry,
    })
    const signature = signK1(vault.recovery.secretKey, message)
    return this.sendPlain(vault, "set_controller", [
      newController,
      true,
      expiry,
      vault.recovery.publicKey.x,
      vault.recovery.publicKey.y,
      signature,
    ])
  }

  /** `request_exit`: starts the independent withdrawal (UFR 19). Amount 0 cancels. */
  requestExit(vault: CardVault, amount: bigint): Promise<CardVaultTxResult> {
    return this.sendPlain(vault, "request_exit", [amount])
  }

  /** `complete_exit`: pays the controller after the independent delay. Spends Vault tokens. */
  completeExit(vault: CardVault, amount: bigint): Promise<CardVaultTxResult> {
    return this.sendSpending(vault, "complete_exit", [amount])
  }

  /** `withdraw` with a Co-signer signature: the fast withdrawal (UFR 15-16). Spends Vault tokens. */
  withdraw(
    vault: CardVault,
    amount: bigint,
    cosig: WithdrawCoSignature,
  ): Promise<CardVaultTxResult> {
    return this.sendSpending(vault, "withdraw", [
      amount,
      cosig.nonce,
      cosig.expiry,
      cosig.publicKey.x,
      cosig.publicKey.y,
      cosig.signature,
    ])
  }

  /** `repay`: pays a shortfall from the Vault to the settlement account (UFR 20). Spends Vault tokens. */
  repay(vault: CardVault, txnHash: Fr, amount: bigint): Promise<CardVaultTxResult> {
    return this.sendSpending(vault, "repay", [txnHash, amount])
  }

  /** The hash of the Co-signer key the Vault trusts, for a check before a send. */
  cosignerKeyHash(key: K1PublicKey): Promise<Fr> {
    return k1KeyHash(key)
  }

  // ---- sending ----

  private contract(vault: CardVault) {
    return Contract.at(vault.address, this.config.artifact, this.wallet)
  }

  private call(vault: CardVault, method: string, args: unknown[]): ContractFunctionInteraction {
    const fn = this.contract(vault).methods[method]
    if (!fn) throw new Error(`the Vault artifact has no function ${method}`)
    return fn(...args)
  }

  private async sendOptions(vault: CardVault): Promise<SendInteractionOptions> {
    const base = await this.wallet.getDefaultSendOptions(this.account)
    const fee = (await this.deps.fee?.()) ?? base.fee
    return {
      ...base,
      ...(fee ? { fee } : {}),
      from: this.account,
      additionalScopes: [...(base.additionalScopes ?? []), vault.address],
    }
  }

  private sendPlain(vault: CardVault, method: string, args: unknown[]): Promise<CardVaultTxResult> {
    return this.sendInteraction(vault, method, this.call(vault, method, args))
  }

  private async sendInteraction(
    vault: CardVault,
    name: string,
    interaction: ContractFunctionInteraction | BatchCall,
  ): Promise<CardVaultTxResult> {
    await this.register(vault)
    const sendOptions = await this.sendOptions(vault)
    const { sentTx, txPromise } = this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash }) => ({ txHash }),
      { sendOptions, kind: undefined },
    )
    const sent = await sentTx
    this.deps.onSent?.(name, sent.txHash)
    return txPromise
  }

  /** A call whose inner token transfer spends Vault notes: the batch carries the enclave's signature. */
  private async sendSpending(
    vault: CardVault,
    method: string,
    args: unknown[],
  ): Promise<CardVaultTxResult> {
    await this.register(vault)
    const sendOptions = await this.sendOptions(vault)
    const interaction = this.call(vault, method, args)
    const { sentTx, txPromise } = this.sendAndWait(
      async () => {
        const tokenContract = await this.tokenService.getTokenContract()
        const operations: Operation[] = [
          { kind: "outerCall", interaction, additionalScopes: [vault.address] },
        ]
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod: sendOptions.fee?.paymentMethod,
          },
          this.account,
          {
            tokenContract,
            signer: this.getTeeSigner(),
            operations,
            buildOperationCall: (op: Operation, capsules: Capsule[]) => {
              if (op.kind !== "outerCall")
                throw new Error("the Vault sends outerCall operations only")
              return op.interaction.with({ capsules, authWitnesses: op.authwits ?? [] })
            },
            resolveSpendMetadata: makeCardVaultSpendMetadataResolver(vault),
          },
        )
        return { interaction: batchCall, sendOpts: sendOpts as BuildTeeOperationSendOpts }
      },
      ({ txHash }) => ({ txHash }),
      { sendOptions },
    )
    const sent = await sentTx
    this.deps.onSent?.(method, sent.txHash)
    return txPromise
  }

  private async waitMined(txHash: string): Promise<void> {
    await waitForTx(
      this.wallet.node,
      TxHash.fromString(txHash),
      { ...this.wallet.defaultWaitOpts },
      this.wallet.pace,
    )
  }
}

export type { ContractArtifact }
