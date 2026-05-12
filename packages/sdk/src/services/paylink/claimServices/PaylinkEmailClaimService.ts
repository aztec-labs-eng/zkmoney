import { ObsidionWallet } from "../../../obsidion/ObsidionWallet.js"
import { MethodOptions, ServiceBase } from "../../ServiceBase.js"
import type { ClaimService, ZkProofClaimInput } from "../types.js"
import { Account } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/aztec.js/tx"
import { ContractBase } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import assert from "assert"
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
    options?: MethodOptions,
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

    const initFn = async () => {
      const interaction = contractInstance.methods.claim!(
        vkey,
        proofFields,
        caller,
        emailHash,
        preEmailHash,
        audHash,
        iat,
        jwkId,
      )
      return { interaction }
    }

    const buildResult = ({ txHash, receipt }: Record<string, unknown>) => ({
      txHash: txHash as string,
      receipt: receipt as TxReceipt,
    })

    // Merge caller-supplied operationId / kind onto sendOptions so they reach
    // `wallet.sendTx` via `interaction.send` (mirrors TokenBridgeService's
    // pattern). The wallet override consumes them for op-id minting,
    // withProvingScope, persistPendingRecord, and the cancelled-local emit.
    const sendOptions =
      options?.operationId !== undefined || options?.kind !== undefined
        ? {
            ...sendOptionsBase,
            ...(options?.operationId !== undefined ? { operationId: options.operationId } : {}),
            ...(options?.kind !== undefined ? { kind: options.kind } : {}),
          }
        : sendOptionsBase

    return this.sendAndWait(initFn, buildResult, {
      sendOptions: {
        ...sendOptions,
        from: recipient.getAddress(),
        additionalScopes: [contractInstance.address],
      },
      profile: options?.profile,
    })
  }
}
