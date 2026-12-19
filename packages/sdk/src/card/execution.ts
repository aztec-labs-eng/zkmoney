import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import {
  BatchCall,
  Contract,
  NO_WAIT,
  type SendInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractService } from "@obsidion/contracts"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { prepareAttestedOperation } from "@oxide/oxide-client/attested_operations.js"
import type {
  SpendMetadataResolver,
  DepositSpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import type { ObsidionWallet, SendTxOptions } from "../obsidion/ObsidionWallet.js"
import { restoreCardVault, type RestoredCardVaultDescriptor } from "./restoredVault.js"
import {
  assertCardWithdrawalAuthority,
  cardFastWithdrawalBytes,
  cardWithdrawalDomainFields,
  verifyCardFastWithdrawal,
  type CardFastWithdrawal,
  type CardNativeKey,
} from "./fastWithdrawal.js"

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("card_chain_observation_unavailable")
  return value as Record<string, unknown>
}
const field = (value: unknown) => {
  if (typeof value !== "bigint" || value < 0n || value >= Fr.MODULUS)
    throw new Error("card_chain_observation_unavailable")
  return new Fr(value)
}
const uint = (value: unknown, bits: number) => {
  if (typeof value !== "bigint" || value < 0n || value >= 1n << BigInt(bits))
    throw new Error("card_chain_observation_unavailable")
  return value
}
const fields = (value: unknown, length: number) => {
  if (!Array.isArray(value) || value.length !== length)
    throw new Error("card_chain_observation_unavailable")
  return value.map((item) => field(item).toBigInt())
}

export interface CardFastWithdrawalProfile {
  programConfigHash: Fr
  protocolVersion: Fr
  registry: { address: AztecAddress; classId: Fr }
  domain: CardFastWithdrawal["domain"]
}

/** Concrete session-wallet execution. Registration discovery must supply the verified descriptor first. */
export class CardFastWithdrawalExecution {
  constructor(
    private wallet: ObsidionWallet,
    private contracts: ContractService,
    private descriptor: RestoredCardVaultDescriptor,
    private signer: RegisteredTeeSigner,
    private profile: CardFastWithdrawalProfile,
    private keys: ReadonlyArray<CardNativeKey & { revision: Uint8Array }>,
    /** Resolvers run inside the send lease. They must not advance or open another lease. */
    private metadata: {
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    } = {},
  ) {}

  private async restoreContext() {
    const restored = await restoreCardVault(
      this.wallet,
      this.contracts,
      this.wallet.node,
      this.descriptor,
    )
    const p = restored.config.program
    const chain = await this.wallet.getChainInfo()
    assertCardVaultProfile(restored, this.profile)
    if (!chain.chainId.equals(p.chain_id) || !chain.version.equals(p.protocol_version))
      throw new Error("card_withdrawal_wrong_program")
    return { restored, chain }
  }

  /** Build fresh authority bytes once. A saved request must keep these exact bytes. */
  async createIntent(amount: bigint, controller: AztecAddress): Promise<CardFastWithdrawal> {
    const { restored } = await this.restoreContext()
    const { value } = await this.wallet.atAnchor(
      async (anchor) => {
        const control = await this.readControl(restored)
        if (!control.cardholder.equals(controller))
          throw new Error("card_withdrawal_wrong_controller")
        const intent: CardFastWithdrawal = {
          domain: {
            ...this.profile.domain,
            rollupId: this.profile.domain.rollupId.slice(),
            programIdHash: this.profile.domain.programIdHash.slice(),
          },
          vault: this.descriptor.address,
          cardholder: controller,
          controllerEpoch: control.epoch,
          actionNonce: control.nonce,
          amount,
          recipient: controller,
          expiresAt: uint(anchor.timestamp, 64) + restored.config.program.request_window,
        }
        cardFastWithdrawalBytes(intent)
        return intent
      },
      { fresh: true },
    )
    return value
  }

  private async readControl(restored: Awaited<ReturnType<typeof restoreCardVault>>) {
    const getter = restored.contract.methods.get_control
    if (!getter) throw new Error("card_control_read_unavailable")
    return decodeCardControl(
      (
        await getter().simulate({
          from: NO_FROM,
          additionalScopes: [this.descriptor.address],
        })
      ).result,
    )
  }

  /** Check approval bytes before the durable chain-attempt marker. Chain authority is checked again at send. */
  verifyApproval(input: {
    intent: CardFastWithdrawal
    keyRevision: Uint8Array
    signature: Uint8Array
  }) {
    if (
      !(input.keyRevision instanceof Uint8Array) ||
      input.keyRevision.length < 1 ||
      input.keyRevision.length > 256
    )
      throw new Error("card_withdrawal_unknown_key_revision")
    const matching = this.keys.filter(
      (key) =>
        key.revision.length === input.keyRevision.length &&
        key.revision.every((byte, index) => byte === input.keyRevision[index]),
    )
    if (matching.length !== 1) throw new Error("card_withdrawal_unknown_key_revision")
    const key = matching[0]!
    verifyCardFastWithdrawal(input.intent, key, input.signature)
    return key
  }

  /** A rejection after onTxHash is unknown. Reconcile it through the persisted hash. */
  async submit(input: {
    intent: CardFastWithdrawal
    keyRevision: Uint8Array
    signature: Uint8Array
    sendOptions?: Omit<
      SendInteractionOptions<typeof NO_WAIT> &
        Pick<SendTxOptions<typeof NO_WAIT>, "finalize" | "confirmGate">,
      "wait" | "from"
    >
    operationId: string
    /** This callback must persist the hash. A storage failure prevents the broadcast. */
    onTxHash: NonNullable<SendTxOptions<typeof NO_WAIT>["onTxHash"]>
  }) {
    if (!input.operationId || typeof input.onTxHash !== "function")
      throw new Error("card_withdrawal_identity_required")
    const key = this.verifyApproval(input)
    const w = input.intent
    const { restored, chain } = await this.restoreContext()
    const p = restored.config.program
    if (
      !w.vault.equals(this.descriptor.address) ||
      !cardWithdrawalDomainFields(this.profile.domain).every(
        (value, index) => value === cardWithdrawalDomainFields(w.domain)[index],
      )
    )
      throw new Error("card_withdrawal_wrong_profile")
    // Oxide token immutables use the wallet's existing source and commitment checks.
    if (!this.wallet.tokenImmutables) throw new Error("card_token_configuration_unavailable")
    const tokenArtifact = await this.contracts.getArtifactForClass(p.token_class.toString())
    await this.wallet.ensureTokenImmutablesStored(this.contracts, p.token, tokenArtifact)
    const token = Contract.at(p.token, tokenArtifact, this.wallet)
    const sendOptions = input.sendOptions ?? (await this.wallet.getDefaultSendOptions(w.cardholder))
    const paymentMethod =
      sendOptions.fee && "paymentMethod" in sendOptions.fee
        ? sendOptions.fee.paymentMethod
        : undefined
    const options: SendTxOptions<typeof NO_WAIT> = {
      ...sendOptions,
      from: w.cardholder,
      additionalScopes: [...(sendOptions.additionalScopes ?? []), w.vault],
      operationId: input.operationId,
      onTxHash: input.onTxHash,
      wait: NO_WAIT,
      preparePayload: async (anchor) => {
        const control = await this.readControl(restored)
        const registryArtifact = await this.contracts.getArtifactForClass(
          p.cosigner_registry_class.toString(),
        )
        const registry = Contract.at(p.cosigner_registry, registryArtifact, this.wallet)
        if (!registry.methods.get_deployment_config || !registry.methods.get_key)
          throw new Error("card_registry_read_unavailable")
        const [deployment, registeredKey] = await Promise.all([
          registry.methods.get_deployment_config().simulate({ from: w.cardholder }),
          registry.methods.get_key(BigInt(key.keyId)).simulate({ from: w.cardholder }),
        ])
        const observed = record(deployment.result)
        assertCardWithdrawalAuthority(w, key, {
          registry: {
            domain: fields(observed.domain, 8),
            programConfigHash: field(observed.config),
            profile: uint(observed.profile, 32),
            protocolVersion: field(observed.protocol_version),
            key: fields(registeredKey.result, 7),
          },
          expectedProgramConfigHash: restored.programConfigHash,
          expectedProtocolVersion: chain.version,
          blockTime: anchor.timestamp,
          control: {
            cardholder: control.cardholder,
            epoch: uint(control.epoch, 64),
            nonce: uint(control.nonce, 64),
          },
        })
        const prepared = await prepareAttestedOperation(
          {
            wallet: this.wallet,
            chain: this.wallet.node,
            paymentMethod,
          },
          {
            contract: token,
            signer: this.signer,
            intent: {
              from: w.vault,
              to: w.recipient,
              amount: w.amount,
              withdraw: false,
              executor: EthAddress.ZERO,
              userPayloadHash: Fr.ZERO,
              proverTip: 0n,
            },
            ...this.metadata,
          },
        )
        // The Vault makes the token call. An extra direct token call would duplicate the action.
        const call = restored.vault.fastWithdrawal(w, key, input.signature)
        return new BatchCall(this.wallet, [call]).request({
          authWitnesses: sendOptions.authWitnesses,
          fee: paymentMethod ? { paymentMethod } : undefined,
          capsules: [...(sendOptions.capsules ?? []), ...prepared.capsules],
        })
      },
    }
    // The wallet holds one anchor from payload preparation through proof and broadcast.
    return this.wallet.sendTx(new ExecutionPayload([], [], [], []), options)
  }
}

/** Named utility ABI output. Packed note offsets do not establish current authority. */
export function decodeCardControl(value: unknown) {
  const control = record(value)
  if (!(control.cardholder instanceof AztecAddress))
    throw new Error("card_chain_observation_unavailable")
  return {
    cardholder: control.cardholder,
    epoch: uint(control.epoch, 64),
    nonce: uint(control.nonce, 64),
  }
}

/** The trusted profile pins the complete immutable program, not only its domain. */
export function assertCardVaultProfile(
  restored: Pick<Awaited<ReturnType<typeof restoreCardVault>>, "config" | "programConfigHash">,
  pinned: CardFastWithdrawalProfile,
) {
  const p = restored.config.program
  const domain = [
    p.posting_version,
    p.chain_id.toBigInt(),
    ...p.rollup_id,
    ...p.program_id_hash,
    p.token.toBigInt(),
    restored.config.buffer.toBigInt(),
  ]
  if (
    !pinned.programConfigHash.equals(restored.programConfigHash) ||
    !pinned.protocolVersion.equals(p.protocol_version) ||
    !pinned.registry.address.equals(p.cosigner_registry) ||
    !pinned.registry.classId.equals(p.cosigner_registry_class) ||
    !domain.every((value, index) => value === cardWithdrawalDomainFields(pinned.domain)[index])
  )
    throw new Error("card_withdrawal_wrong_profile")
}
