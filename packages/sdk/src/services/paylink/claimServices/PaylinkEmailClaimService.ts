import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase, buildTeeOperation } from "../../ServiceBase.js"
import type { ClaimService, ClaimPaymentTeeContext, ZkProofClaimInput } from "../types.js"
import { Account } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import assert from "assert"

/**
 * Claim service for email paylinks (zkJWT proof verified on-chain).
 *
 * Dispatch routes through {@link buildTeeOperation} so the asserted-token
 * `transfer_private_to_private(paylink, claimer, amount)` invoked inside
 * `paylink.claim()` collects TEE-attested DA capsules + publish_da in the
 * same batched tx. The TEE context (signer, resolver, tokenContract, amount)
 * is constructed by `PaylinkService.claimPaylink` and threaded through here
 * — this leaf never builds them itself.
 */
export class PaylinkEmailClaimService extends ServiceBase implements ClaimService {
  private sender: Account

  constructor(wallet: ObsidionWallet, sender: Account) {
    super(wallet)
    this.sender = sender
  }

  public async claimPayment(
    contractInstance: ContractBase,
    proof: ZkProofClaimInput,
    recipient: Account,
    options: MethodOptions<ClaimPaymentTeeContext>,
  ): Promise<{
    txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
    txHash: Promise<string>
  }> {
    this.emitInit()

    assert(proof.zkProof, "zkProof is required")
    const { vkey, proof: proofFields, public_inputs } = proof.zkProof
    const [caller, emailHash, preEmailHash, audHash, iat, jwkId] = public_inputs.map(
      (hex: string) => Fr.fromHexString(hex),
    )

    const sendOptionsBase = await this.getSendOptions(this.sender.getAddress(), options)
    const paymentMethod = options.sendOptions?.fee?.paymentMethod as
      | SponsoredFeePaymentMethod
      | undefined

    const initFn = async () => {
      const result = await buildTeeOperation(
        {
          wallet: this.wallet,
          node: this.wallet.node,
          paymentMethod,
        },
        recipient.getAddress(),
        {
          tokenContract: options.tokenContract,
          signer: options.teeSigner,
          operations: [
            {
              kind: "transfer",
              from: contractInstance.address,
              to: recipient.getAddress(),
              amount: options.amount,
            },
          ],
          buildOperationCall: (_op, capsules) =>
            contractInstance.methods
              .claim!(vkey, proofFields, caller, emailHash, preEmailHash, audHash, iat, jwkId)
              .with({ capsules }),
          resolveSpendMetadata: options.resolveSpendMetadata,
          additionalScopes: [contractInstance.address],
        },
      )

      // Post-sim share-link tampering guard. See PaylinkDirectClaimService for
      // the rationale on picking by owner instead of array index.
      const destNote = result.tokenOperation.createdNotes.find((n) =>
        n.owner.equals(recipient.getAddress()),
      )
      if (!destNote || destNote.amount.toBigInt() !== options.amount) {
        throw new Error(
          `[PaylinkEmailClaimService] Share-link amount mismatch: link says ${options.amount}, collected destination note ${destNote?.amount.toBigInt() ?? "missing"}`,
        )
      }

      return { interaction: result.batchCall, sendOpts: result.sendOpts }
    }

    const buildResult = ({ txHash, receipt }: Record<string, unknown>) => ({
      txHash: txHash as string,
      receipt: receipt as TxReceipt,
    })

    // Merge caller-supplied operationId / kind onto sendOptions so they reach
    // `wallet.sendTx` via `BatchCall.send` (consumed for op-id minting,
    // withProvingScope, persistPendingRecord, and the cancelled-local emit).
    const sendOptions =
      options.operationId !== undefined || options.kind !== undefined
        ? {
            ...sendOptionsBase,
            ...(options.operationId !== undefined ? { operationId: options.operationId } : {}),
            ...(options.kind !== undefined ? { kind: options.kind } : {}),
          }
        : sendOptionsBase

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: {
        ...sendOptions,
        from: recipient.getAddress(),
        additionalScopes: [contractInstance.address],
      },
      profile: options.profile,
      operationId: options.operationId,
      kind: options.kind,
    })
  }
}
