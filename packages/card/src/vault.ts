// The user's side of the Vault: create and fund, cards, withdrawals, exits, caps, cardholder and views.
// Token spends go through the wallet's two-pass Oxide send (`buildTeeOperation`), as the paylink does.
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  BatchCall,
  Contract,
  type ContractFunctionInteraction,
  type SendInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import { ExecutionPayload, mergeExecutionPayloads, type Capsule } from "@aztec-labs/stdlib/tx"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import {
  buildTeeOperation,
  ServiceBase,
  type MethodOptions,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { loadCardArtifacts, type CardArtifacts } from "./artifacts.js"
import {
  vaultArgs,
  vaultInstance,
  type ProgramConfig,
  type VaultKeys,
} from "./derive.js"
import { keyArg, sigArg, type P256PublicKey } from "./p256.js"
import { exitProgress, type ExitProgress } from "./exit.js"
import { vaultSpendResolver } from "./spend.js"

export type Cosignature = {
  nonce: bigint
  expiry: bigint
  key: P256PublicKey
  sig: Uint8Array
}

export type Binding = { slot: number; key: P256PublicKey; sig: Uint8Array }

export type VaultView = {
  controller: { current: string; next: string; nextAt: bigint }
  caps: { perTxn: bigint; perDay: bigint; nextPerTxn: bigint; nextPerDay: bigint; nextAt: bigint }
  cards: { card: bigint; from: bigint; until: bigint }[]
  exits: { amountUnits: bigint; recordedAt: bigint }[]
}

export type UserVault = { address: AztecAddress; keys: VaultKeys; contract: Contract }

/** What the card client needs of the wallet session. */
export type CardChain = {
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** The Oxide token contract of the program. */
  tokenContract: Contract
  teeSigner: RegisteredTeeSigner
  program: ProgramConfig
}

type SendResult = { txHash: string }

/** The operation type of the wallet's Oxide send: a token transfer, or a call that spends tokens in a contract. */
type SendOps = Parameters<typeof buildTeeOperation>[2]
type TokenOp = SendOps["operations"][number]
type OuterCall = Extract<TokenOp, { kind: "outerCall" }>

/** Whole entrypoint calls: the account entrypoint holds 5, and the Oxide send adds `publish_da` and a fee call. */
const TOKEN_CALLS_WITH_DEPLOY = 2
const TOKEN_CALLS_ALONE = 3

/** An `ExecutionPayload` that the Oxide batch can attach capsules to, in the place of a contract call. */
function payloadCall(payload: () => Promise<ExecutionPayload>): ContractFunctionInteraction {
  const make = (extra: { capsules: Capsule[] }): unknown => ({
    request: async () =>
      mergeExecutionPayloads([await payload(), new ExecutionPayload([], [], extra.capsules)]),
    with: (more: { capsules?: Capsule[] }) =>
      make({ capsules: [...extra.capsules, ...(more.capsules ?? [])] }),
  })
  return make({ capsules: [] }) as ContractFunctionInteraction
}

export class VaultService extends ServiceBase {
  private artifacts: CardArtifacts | undefined

  constructor(private readonly chain: CardChain) {
    super(chain.wallet, chain.teeSigner)
  }

  private get account() {
    return this.chain.account
  }

  private async cardArtifacts(): Promise<CardArtifacts> {
    return (this.artifacts ??= await loadCardArtifacts())
  }

  private async sendOptions(options: MethodOptions | undefined, vault?: AztecAddress) {
    const base: SendInteractionOptions =
      options?.sendOptions ?? (await this.wallet.getDefaultSendOptions(this.account.getAddress()))
    return {
      ...options,
      sendOptions: {
        ...base,
        from: this.account.getAddress(),
        additionalScopes: [...(base.additionalScopes ?? []), ...(vault ? [vault] : [])],
      },
    }
  }

  /** The program's contracts that a Vault call reaches must be in this PXE, with the Card System as a note sender. */
  async registerProgram(): Promise<void> {
    const { program } = this.chain
    const artifacts = await this.cardArtifacts()
    for (const [address, artifact] of [
      [program.registry, artifacts.registry],
      [program.pca, artifacts.pca],
    ] as const) {
      const instance = await this.wallet.node.getContract(address)
      if (!instance) throw new Error(`The node has no contract instance at ${address.toString()}.`)
      await this.wallet.registerContract(instance, artifact)
    }
    if (program.cardSystemSender) await this.wallet.registerSender(program.cardSystemSender)
  }

  /** Registers the Vault of `keys` with its full secret, so this PXE reads and spends its notes. */
  async openVault(keys: VaultKeys): Promise<UserVault> {
    const artifacts = await this.cardArtifacts()
    const instance = await vaultInstance(this.chain.program, keys, artifacts.vault)
    await this.wallet.registerContract(instance, artifacts.vault, keys.secretKey)
    return {
      address: instance.address,
      keys,
      contract: Contract.at(instance.address, artifacts.vault, this.wallet),
    }
  }

  private async resolver(vault?: UserVault): Promise<SpendMetadataResolver> {
    const own = await this.account.makeSpendMetadataResolver()
    if (!vault) return own
    const instance = await vaultInstance(this.chain.program, vault.keys, (await this.cardArtifacts()).vault)
    return vaultSpendResolver(instance, vault.keys.secretKey, own)
  }

  private transferOp(to: AztecAddress, amount: bigint): TokenOp {
    return { kind: "transfer", from: this.account.getAddress(), to, amount }
  }

  /** One Oxide-signed transaction: `ops`, each either a token transfer or a Vault call that spends tokens. */
  private async sendTokenOps(
    ops: ({ call: ContractFunctionInteraction; scopes: AztecAddress[] } | { transfer: TokenOp })[],
    vault: UserVault | undefined,
    options: MethodOptions | undefined,
  ): Promise<SendResult> {
    const withScope = await this.sendOptions(options, vault?.address)
    const tokenContract = this.chain.tokenContract
    const operations = ops.map((op) =>
      "transfer" in op
        ? op.transfer
        : ({
            kind: "outerCall",
            interaction: op.call,
            additionalScopes: op.scopes,
          } satisfies OuterCall),
    )
    const buildOperationCall = (op: TokenOp, capsules: Capsule[]): ContractFunctionInteraction => {
      if (op.kind === "outerCall") return op.interaction.with({ capsules })
      if (op.kind !== "transfer") throw new Error(`The card client sends no ${op.kind} operation.`)
      return tokenContract.methods.transfer!(
        op.from,
        op.to,
        op.amount,
        op.meta ?? Array<Fr>(tokenMetaLength(tokenContract)).fill(Fr.ZERO),
        op.authwitNonce ?? 0,
      ).with({ capsules })
    }
    const { txPromise } = this.sendAndWait(
      async () => {
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod: withScope.sendOptions.fee?.paymentMethod,
            operationId: options?.operationId,
            benchmarkFlow: options?.kind,
          },
          this.account.getAddress(),
          {
            tokenContract,
            signer: this.chain.teeSigner,
            operations,
            buildOperationCall,
            resolveSpendMetadata: await this.resolver(vault),
            resolveDepositSpendMetadata: await this.account.makeDepositSpendMetadataResolver(),
          },
        )
        return { interaction: batchCall, sendOpts }
      },
      ({ txHash }) => ({ txHash }),
      withScope,
    )
    return txPromise
  }

  /** A transaction with no token spend: sent as it is. */
  private async sendPlain(
    call: ContractFunctionInteraction,
    vault: AztecAddress,
    options: MethodOptions | undefined,
  ): Promise<SendResult> {
    const withScope = await this.sendOptions(options, vault)
    const { txPromise } = this.sendAndWait(
      async () => ({ interaction: new BatchCall(this.wallet, [call]) }),
      ({ txHash }) => ({ txHash }),
      withScope,
    )
    return txPromise
  }

  /**
   * Creates the Vault and funds it from the user's token balance in one transaction (B-UFR-2). The first transaction
   * funds at most two transfers of the token's cap. A larger amount goes in at once with further `deposit` calls.
   */
  async createAndFundVault(
    keys: VaultKeys,
    amountUnits: bigint,
    options?: MethodOptions,
  ): Promise<UserVault & { txHash: string; deposited: bigint }> {
    const { program } = this.chain
    const artifacts = await this.cardArtifacts()
    const { publicKeys } = await deriveKeys(keys.secretKey)
    const deployment = Contract.deploy(
      this.wallet,
      artifacts.vault,
      vaultArgs(program, keys),
      "constructor",
      { publicKeys, salt: keys.salt, universalDeploy: true },
    )
    const instance = await deployment.getInstance()
    await this.wallet.registerContract(instance, artifacts.vault, keys.secretKey)
    const vault: UserVault = {
      address: instance.address,
      keys,
      contract: Contract.at(instance.address, artifacts.vault, this.wallet),
    }
    const first = chunks(amountUnits, program.maxTransferUnits).slice(0, TOKEN_CALLS_WITH_DEPLOY)
    const deposited = first.reduce((n, c) => n + c, 0n)
    // The Vault stays private: no class or instance publication (NFR 21).
    const deploy = payloadCall(() =>
      deployment.request({ skipClassPublication: true, skipInstancePublication: true }),
    )
    const { txHash } = await this.sendTokenOps(
      [
        { call: deploy, scopes: [instance.address] },
        ...first.map((part) => ({ transfer: this.transferOp(vault.address, part) })),
      ],
      vault,
      options,
    )
    if (deposited < amountUnits) await this.deposit(vault.address, amountUnits - deposited, options)
    return { ...vault, txHash, deposited: amountUnits }
  }

  /** A deposit or a repayment: a plain token transfer from the user's balance (B-UFR-3, B-UFR-22). */
  async deposit(vault: AztecAddress, amountUnits: bigint, options?: MethodOptions): Promise<SendResult[]> {
    const parts = chunks(amountUnits, this.chain.program.maxTransferUnits)
    const sent: SendResult[] = []
    for (let i = 0; i < parts.length; i += TOKEN_CALLS_ALONE) {
      sent.push(
        await this.sendTokenOps(
          parts.slice(i, i + TOKEN_CALLS_ALONE).map((part) => ({ transfer: this.transferOp(vault, part) })),
          undefined,
          options,
        ),
      )
    }
    return sent
  }

  /** Adds a card with the card's binding and the Card System's co-signature. It applies at once. */
  addCardCosigned(
    vault: UserVault,
    card: bigint,
    binding: Binding,
    cosig: Cosignature,
    options?: MethodOptions,
  ): Promise<SendResult> {
    return this.sendPlain(
      vault.contract.methods.add_card_cosigned!(
        card,
        binding.slot,
        keyArg(binding.key),
        sigArg(binding.sig),
        cosig.nonce,
        cosig.expiry,
        keyArg(cosig.key),
        sigArg(cosig.sig),
      ),
      vault.address,
      options,
    )
  }

  /** Adds a card with no co-signature. It applies after the user change delay. */
  addCard(vault: UserVault, card: bigint, binding: Binding, options?: MethodOptions): Promise<SendResult> {
    return this.sendPlain(
      vault.contract.methods.add_card!(card, binding.slot, keyArg(binding.key), sigArg(binding.sig)),
      vault.address,
      options,
    )
  }

  /** Fast withdrawal to the user's balance, co-signed by the Card System. */
  withdraw(
    vault: UserVault,
    amountUnits: bigint,
    cosig: Cosignature,
    options?: MethodOptions,
  ): Promise<SendResult> {
    const call = vault.contract.methods.withdraw!(
      amountUnits,
      cosig.nonce,
      cosig.expiry,
      keyArg(cosig.key),
      sigArg(cosig.sig),
    )
    return this.sendTokenOps([{ call, scopes: [vault.address] }], vault, options)
  }

  /**
   * Starts an independent withdrawal. No Card System call is needed. Exits are numbered, and the index comes from the
   * chain: the number of open-exit nullifiers, which needs the previous exit finished. A caller can pass its own.
   */
  async requestExit(
    vault: UserVault,
    amountUnits: bigint,
    options?: MethodOptions & { index?: number },
  ): Promise<SendResult> {
    let index = options?.index
    if (index === undefined) {
      const progress = await exitProgress(this.wallet.node, vault.address, vault.keys.secretKey)
      if (progress.kind === "open") {
        throw new Error(`Exit ${progress.openIndex} of this Vault is still open. Finish it before a new request.`)
      }
      index = progress.nextIndex
    }
    return this.sendPlain(vault.contract.methods.request_exit!(amountUnits, index), vault.address, options)
  }

  /** The Vault's token balance, read from this PXE. */
  async balance(vault: UserVault): Promise<bigint> {
    await this.wallet.advance()
    const r = await this.chain.tokenContract.methods.balance_of!(vault.address).simulate({
      from: this.account.getAddress(),
      additionalScopes: [vault.address],
    })
    return BigInt((r as { result: { toString(): string } }).result.toString())
  }

  /** The time of the latest block, in seconds. The Vault's exit delay counts in this clock. */
  async chainTime(): Promise<bigint> {
    const block = await this.wallet.node.getBlockData("latest")
    if (!block) throw new Error("The node has no block.")
    return BigInt(block.header.globalVariables.timestamp)
  }

  /** What the independent withdrawal screen needs, from the chain alone. */
  async exitStatus(vault: UserVault): Promise<{
    balanceUnits: bigint
    exits: VaultView["exits"]
    progress: ExitProgress
    now: bigint
  }> {
    const [view, balanceUnits, progress, now] = await Promise.all([
      this.view(vault),
      this.balance(vault),
      exitProgress(this.wallet.node, vault.address, vault.keys.secretKey),
      this.chainTime(),
    ])
    return { balanceUnits, exits: view.exits, progress, now }
  }

  /** The hash of the transaction that created the Vault: the one that wrote its first note. */
  async creationTxHash(vault: UserVault): Promise<string> {
    await this.wallet.advance()
    const notes = await this.wallet.getNotes({ contractAddress: vault.address, owner: vault.address, scopes: [vault.address] })
    const first = [...notes].sort((a, b) => Number(a.l2BlockNumber) - Number(b.l2BlockNumber))[0]
    if (!first) throw new Error("This PXE holds no note of the Vault, so it cannot find its creation transaction.")
    return first.txHash.toString()
  }

  /** Finishes an independent withdrawal after the exit delay. No Card System call is needed. */
  finishExit(vault: UserVault, amountUnits: bigint, options?: MethodOptions): Promise<SendResult> {
    const call = vault.contract.methods.finish_exit!(amountUnits)
    return this.sendTokenOps([{ call, scopes: [vault.address] }], vault, options)
  }

  /** Ends a short exit and gives up its rest: the rest stays in the Vault. No Card System call is needed. */
  closeExit(vault: UserVault, options?: MethodOptions): Promise<SendResult> {
    return this.sendPlain(vault.contract.methods.close_exit!(), vault.address, options)
  }

  /** Sets the caps. They apply after the user change delay. */
  setCaps(vault: UserVault, perTxn: bigint, perDay: bigint, options?: MethodOptions): Promise<SendResult> {
    return this.sendPlain(vault.contract.methods.set_caps!(perTxn, perDay), vault.address, options)
  }

  /** Names a new cardholder. With the recovery secret, a new device can do it with no old controller. */
  setCardholder(
    vault: UserVault,
    next: AztecAddress,
    recoverySecret?: Fr,
    options?: MethodOptions,
  ): Promise<SendResult> {
    return this.sendPlain(
      vault.contract.methods.set_cardholder!(next, recoverySecret ?? Fr.ZERO),
      vault.address,
      options,
    )
  }

  /** Reads the Vault's own notes: controller, caps, cards and exit requests. */
  async view(vault: UserVault): Promise<VaultView> {
    const scopes = { from: this.account.getAddress(), additionalScopes: [vault.address] }
    const m = vault.contract.methods
    const [controller, caps, cards, exits] = await Promise.all([
      m.view_controller!().simulate(scopes),
      m.view_caps!().simulate(scopes),
      m.view_cards!().simulate(scopes),
      m.view_exits!().simulate(scopes),
    ])
    const c = (controller as { result: Record<string, unknown> }).result
    const k = (caps as { result: Record<string, unknown> }).result
    const list = (v: unknown): Record<string, unknown>[] => {
      const bounded = (v as { result: { storage: Record<string, unknown>[]; len: bigint | number } }).result
      return bounded.storage.slice(0, Number(bounded.len))
    }
    return {
      controller: {
        current: String(c.current),
        next: String(c.next),
        nextAt: BigInt(c.next_at as bigint),
      },
      caps: {
        perTxn: BigInt(k.per_txn as bigint),
        perDay: BigInt(k.per_day as bigint),
        nextPerTxn: BigInt(k.next_per_txn as bigint),
        nextPerDay: BigInt(k.next_per_day as bigint),
        nextAt: BigInt(k.next_at as bigint),
      },
      cards: list(cards).map((n) => ({
        card: BigInt(n.card as bigint),
        from: BigInt(n.from as bigint),
        until: BigInt(n.until as bigint),
      })),
      exits: list(exits).map((n) => ({
        amountUnits: BigInt(n.amount as bigint),
        recordedAt: BigInt(n.recorded_at as bigint),
      })),
    }
  }
}

/** The token transfers that make `amount`, each at most `max`. */
export function chunks(amount: bigint, max: bigint): bigint[] {
  if (max <= 0n) throw new Error("The transfer cap must be positive")
  const out: bigint[] = []
  for (let left = amount; left > 0n; left -= out[out.length - 1]!) out.push(left > max ? max : left)
  return out
}

function tokenMetaLength(token: Contract): number {
  const transfer = token.artifact.functions.find((f) => f.name === "transfer")
  const meta = transfer?.parameters.find((p) => p.name === "meta")
  if (meta?.type.kind !== "array") throw new Error("The token has no transfer meta array.")
  return meta.type.length
}

export type { ContractArtifact }
