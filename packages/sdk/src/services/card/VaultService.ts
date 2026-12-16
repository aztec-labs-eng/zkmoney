/**
 * The user's side of a Vault on L2 (Card System design 2.3 and 6): create and fund, top up, co-signed
 * withdrawal, independent withdrawal (`request_exit`, `complete_exit`), card additions and the caps and
 * controller changes. Each call is a real L2 transaction through the wallet's PXE, passkey signer and
 * Oxide TEE pipeline. A call that moves tokens out of the Vault rides the pipeline as an `outerCall`:
 * the Vault's own notes are spent, so the TEE gets the Vault's keys through its spend metadata.
 */
import {
  Contract,
  type ContractFunctionInteraction,
  type SendInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type {
  DepositSpendMetadataResolver,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { ServiceBase, type MethodOptions } from "../ServiceBase.js"
import { buildTeeOperation } from "../tee/teeOperation.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import { buildOperationCall as outerCallBuilder } from "../paylink/claim/paylinkClaimSubmit.js"
import { resolveFeePaymentMethod } from "../helpers/feeResolution.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import type { VaultKeyMaterial } from "./vaultKeys.js"
import { vaultConstructorArgs, vaultInstance } from "./vaultKeys.js"
import { registerVault } from "./vaultRegistration.js"
import type { VaultVersion } from "./vaultRecovery.js"
import { composeSpendMetadataResolvers, makeVaultSpendMetadataResolver } from "./vaultSpendMetadata.js"
import { signRecovery } from "./vaultRecoverySigning.js"
import { vaultSignatureArg } from "./vaultSignature.js"
import { packCardId, readVault, type VaultView } from "./vaultViews.js"

/** A Vault the service can call: its release, its instance and its keys. */
export interface VaultHandle {
  version: VaultVersion
  instance: ContractInstanceWithAddress
  keys: VaultKeyMaterial
}

/** The co-signature the Card System's account-api issues for one withdrawal or card addition. */
export interface CoSignature {
  r: string
  s: string
}

export interface VaultServiceDeps {
  wallet: ObsidionWallet
  /** The user's L2 account address: the Vault's controller and the sender of every call. */
  account: AztecAddress
  /** The Card System's L2 account, registered as a note sender (platform facts). */
  cardSystem: AztecAddress
  /** The Oxide token contract and its largest single move. */
  token(): Promise<{ contract: Contract; maxNoteAmount: bigint }>
  /** The TEE signer of the session. */
  teeSigner: RegisteredTeeSigner
  /** Spend metadata of the user's own notes: `ObsidionAccount.makeSpendMetadataResolver()`. */
  resolveUserSpendMetadata: SpendMetadataResolver
  resolveUserDepositSpendMetadata?: DepositSpendMetadataResolver
}

export interface CreateAndFundOptions extends MethodOptions {
  /**
   * Whether the deploy publishes the class and the instance. The Vault's exit signal is public, so its
   * instance is published at creation by default. Its class is published once by whoever deploys it, so
   * the default skips it; pass `class: true` where nobody has.
   */
  publish?: { class?: boolean; instance?: boolean }
}

type Call = MethodOptions

/** Splits `total` into parts of at most `max`. */
export function splitAmount(total: bigint, max: bigint): bigint[] {
  if (total <= 0n || max <= 0n) throw new Error("amount and cap must be positive")
  const parts: bigint[] = []
  for (let left = total; left > 0n; left -= max) parts.push(left < max ? left : max)
  return parts
}

export class VaultService extends ServiceBase {
  constructor(private readonly deps: VaultServiceDeps) {
    super(deps.wallet, deps.teeSigner)
  }

  /** The contract handle of a Vault, bound to the wallet. */
  contract(vault: Pick<VaultHandle, "instance" | "version">): Contract {
    return Contract.at(vault.instance.address, vault.version.artifact, this.deps.wallet)
  }

  /** Reads the Vault's controller, caps, cards and exit request in the user's PXE. */
  readState(vault: VaultHandle): Promise<VaultView> {
    return readVault(this.contract(vault), this.deps.account, vault.instance.address)
  }

  /** Registers the Vault with the PXE: class, instance, keys, and the Card System as a note sender. */
  register(vault: VaultHandle): Promise<void> {
    return registerVault({
      wallet: this.deps.wallet,
      instance: vault.instance,
      artifact: vault.version.artifact,
      keys: vault.keys,
      cardSystem: this.deps.cardSystem,
    })
  }

  /** The address of Vault `keys.index` under `version`, before it exists. */
  async handleFor(version: VaultVersion, keys: VaultKeyMaterial): Promise<VaultHandle> {
    return { version, keys, instance: await vaultInstance(version.artifact, version.config, keys) }
  }

  /**
   * Creates the Vault and funds it from the user's own token balance in one transaction (B-UFR-2).
   * The first note of the Vault is the user's transfer, so a Vault that exists is a Vault that holds
   * funds. `amount` is in token base units and at most the token's single-move cap.
   */
  async createAndFund(vault: VaultHandle, amount: bigint, options?: CreateAndFundOptions) {
    const { deps } = this
    await this.register(vault)
    const { contract: tokenContract, maxNoteAmount } = await deps.token()
    if (amount <= 0n || amount > maxNoteAmount) {
      throw new Error(`a Vault is funded with 1 to ${maxNoteAmount} units in one transaction`)
    }
    const sendOptions = await this.getSendOptions(deps.account, options)
    const paymentMethod = (await resolveFeePaymentMethod(options, undefined, deps.wallet, deps.account))
    // The deploy payload is built first. `sendTx` builds the batch inside the PXE queue, and a wallet
    // call from there stalls it (spike gotcha 1).
    const deployment = Contract.deploy(
      deps.wallet,
      vault.version.artifact,
      vaultConstructorArgs(vault.version.config, vault.keys.recovery.publicKey),
      "constructor",
      { publicKeys: vault.keys.publicKeys, salt: vault.keys.salt, universalDeploy: true },
    )
    const payload = await deployment.request({
      skipClassPublication: !options?.publish?.class,
      skipInstancePublication: options?.publish?.instance === false,
    })
    return this.sendAndWait(
      async () => {
        const { batchCall, sendOpts } = await buildTeeOperation(
          { wallet: deps.wallet, node: deps.wallet.node, paymentMethod, operationId: options?.operationId, benchmarkFlow: options?.kind },
          deps.account,
          {
            tokenContract,
            signer: deps.teeSigner,
            operations: [
              {
                kind: "transfer",
                from: deps.account,
                to: vault.instance.address,
                amount,
                meta: buildTransferMetaForSend({}),
              },
            ],
            buildOperationCall: (op, capsules) => buildTokenOperationCall(tokenContract, op, capsules),
            // The deployment runs after the transfer, without capsules: it calls no token function.
            teeUnsignedInteractions: [payload as unknown as ContractFunctionInteraction],
            resolveSpendMetadata: deps.resolveUserSpendMetadata,
            resolveDepositSpendMetadata: deps.resolveUserDepositSpendMetadata,
            additionalScopes: [vault.instance.address],
          },
        )
        return { interaction: batchCall, sendOpts, address: vault.instance.address }
      },
      ({ txHash, receipt, address }) => ({ txHash, receipt, vault: address.toString() }),
      this.callOptions(sendOptions, vault, options),
    )
  }

  /** Adds funds to a Vault from the user's balance: a plain token transfer, no Vault function (B-UFR-3). */
  async topUp(vault: VaultHandle, amount: bigint, options?: Call) {
    const { deps } = this
    const { contract: tokenContract, maxNoteAmount } = await deps.token()
    if (amount <= 0n || amount > maxNoteAmount) {
      throw new Error(`a top-up moves 1 to ${maxNoteAmount} units in one transaction`)
    }
    const sendOptions = await this.getSendOptions(deps.account, options)
    const paymentMethod = await resolveFeePaymentMethod(options, undefined, deps.wallet, deps.account)
    return this.sendAndWait(
      async () => {
        const { batchCall, sendOpts } = await buildTeeOperation(
          { wallet: deps.wallet, node: deps.wallet.node, paymentMethod, operationId: options?.operationId, benchmarkFlow: options?.kind },
          deps.account,
          {
            tokenContract,
            signer: deps.teeSigner,
            operations: [
              {
                kind: "transfer",
                from: deps.account,
                to: vault.instance.address,
                amount,
                meta: buildTransferMetaForSend({}),
              },
            ],
            buildOperationCall: (op, capsules) => buildTokenOperationCall(tokenContract, op, capsules),
            resolveSpendMetadata: deps.resolveUserSpendMetadata,
            resolveDepositSpendMetadata: deps.resolveUserDepositSpendMetadata,
            additionalScopes: [vault.instance.address],
          },
        )
        return { interaction: batchCall, sendOpts }
      },
      ({ txHash, receipt }) => ({ txHash, receipt }),
      this.callOptions(sendOptions, vault, options),
    )
  }

  /**
   * Fast withdrawal: pays `amount` to the user against the co-signature of the Card System. One
   * transaction moves at most the token's single-move cap, so the permit's amount must too.
   */
  withdraw(
    vault: VaultHandle,
    permit: { amount: bigint; nonce: string | bigint; expiry: number | bigint; signature: CoSignature },
    options?: Call,
  ) {
    return this.spendFromVault(
      vault,
      (methods) =>
        methods.withdraw!(
          permit.amount,
          toField(permit.nonce),
          BigInt(permit.expiry),
          vaultSignatureArg(permit.signature),
        ),
      options,
    )
  }

  /** Independent withdrawal, step 1: records the request and its payout time on L2 (B-UFR-21). */
  requestExit(vault: VaultHandle, amount: bigint, options?: Call) {
    return this.callVault(vault, (methods) => methods.request_exit!(amount), options)
  }

  /** Independent withdrawal, step 2, after the payout time: pays `amount` to the user. No Labs service. */
  completeExit(vault: VaultHandle, amount: bigint, options?: Call) {
    return this.spendFromVault(vault, (methods) => methods.complete_exit!(amount), options)
  }

  /** Adds a card at once, with the Card System's co-signature (B-UFR-32). `cardId` is the provider's. */
  addCardCosigned(
    vault: VaultHandle,
    permit: {
      cardId: string
      /** The provider id of the card that this one replaces; the Vault retires it. */
      replacedCardId?: string | null
      nonce: string | bigint
      expiry: number | bigint
      signature: CoSignature
    },
    options?: Call,
  ) {
    const [cardLo, cardHi] = packCardId(permit.cardId)
    const [replacedLo, replacedHi] = permit.replacedCardId ? packCardId(permit.replacedCardId) : [0n, 0n]
    return this.callVault(
      vault,
      (methods) =>
        methods.add_card_cosigned!(
          cardLo,
          cardHi,
          replacedLo,
          replacedHi,
          toField(permit.nonce),
          BigInt(permit.expiry),
          vaultSignatureArg(permit.signature),
        ),
      options,
    )
  }

  /**
   * Takes control of the Vault from the recovery key, sent from the account that becomes its controller
   * (DP-8). The change applies after the user-change delay, and the old controller stays current until then.
   */
  async recoverController(vault: VaultHandle, newController: AztecAddress, nonce: bigint, options?: Call) {
    const signature = await signRecovery(vault.keys.recovery.secretKey, {
      vault: vault.instance.address.toBigInt(),
      newController: newController.toBigInt(),
      nonce,
    })
    return this.callVault(
      vault,
      (methods) =>
        methods.recover_controller!(newController, new Fr(nonce), vaultSignatureArg(signature)),
      options,
    )
  }

  /** The new caps start after the user-change delay (B-UFR-13). Amounts are USD cents. */
  setCaps(vault: VaultHandle, caps: { perTxn: bigint; perDay: bigint }, options?: Call) {
    return this.callVault(vault, (methods) => methods.set_caps!(caps.perTxn, caps.perDay), options)
  }

  /** The new controller applies after the user-change delay, and the old one stays current until then. */
  setController(vault: VaultHandle, controller: AztecAddress, options?: Call) {
    return this.callVault(vault, (methods) => methods.set_controller!(controller), options)
  }

  // ── transport ────────────────────────────────────────────────────────────────

  private callOptions(
    sendOptions: SendInteractionOptions,
    vault: Pick<VaultHandle, "instance">,
    options?: Call,
  ) {
    return {
      sendOptions: {
        ...sendOptions,
        from: this.deps.account,
        additionalScopes: [...(sendOptions.additionalScopes ?? []), vault.instance.address],
      },
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
      confirmGate: options?.confirmGate,
      silent: options?.silent,
    }
  }

  /** A call that spends no token note: sent as one call of the user's account. */
  private async callVault(
    vault: VaultHandle,
    build: (methods: Contract["methods"]) => ContractFunctionInteraction,
    options?: Call,
  ) {
    const sendOptions = await this.getSendOptions(this.deps.account, options)
    const interaction = build(this.contract(vault).methods)
    return this.sendAndWait(
      async () => ({ interaction: interaction as never }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      this.callOptions(sendOptions, vault, options),
    )
  }

  /** A call that spends the Vault's own token notes, through the TEE pipeline. */
  private async spendFromVault(
    vault: VaultHandle,
    build: (methods: Contract["methods"]) => ContractFunctionInteraction,
    options?: Call,
  ) {
    const { deps } = this
    const { contract: tokenContract } = await deps.token()
    const sendOptions = await this.getSendOptions(deps.account, options)
    const paymentMethod = await resolveFeePaymentMethod(options, undefined, deps.wallet, deps.account)
    const interaction = build(this.contract(vault).methods)
    const resolveSpendMetadata = composeSpendMetadataResolvers(
      vault.instance.address,
      makeVaultSpendMetadataResolver(vault.instance, vault.keys),
      deps.resolveUserSpendMetadata,
    )
    return this.sendAndWait(
      async () => {
        const { batchCall, sendOpts } = await buildTeeOperation(
          { wallet: deps.wallet, node: deps.wallet.node, paymentMethod, operationId: options?.operationId, benchmarkFlow: options?.kind },
          deps.account,
          {
            tokenContract,
            signer: deps.teeSigner,
            operations: [
              { kind: "outerCall", interaction, additionalScopes: [vault.instance.address] },
            ],
            buildOperationCall: outerCallBuilder,
            resolveSpendMetadata,
            resolveDepositSpendMetadata: deps.resolveUserDepositSpendMetadata,
          },
        )
        return { interaction: batchCall, sendOpts }
      },
      ({ txHash, receipt }) => ({ txHash, receipt }),
      this.callOptions(sendOptions, vault, options),
    )
  }
}

/** A field from a bigint, a decimal string (the Card System's form) or a `0x` hex string. */
function toField(value: string | bigint): Fr {
  if (typeof value !== "bigint" && !/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) {
    throw new Error("a field is a bigint, a decimal string or 0x hex")
  }
  return new Fr(BigInt(value))
}
