import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { TxReceipt } from "@aztec/stdlib/tx"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { DEFAULT_CONTRACTS, ObsidionTokenBridgeContract } from "@obsidion/contracts"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { TokenService } from "./TokenService.js"
import { makePaylinkPreDispatchAbortError } from "../obsidion/cancel/abort.js"

/**
 * Service wrapping the consolidated L2 bridge contract (Phase B of the
 * oxide-interop refactor, docs/plans/oxide-interop-refactor.md sections 3.2 /
 * 8.2). The bridge now owns the token balance state directly. This service
 * exposes the L1<->L2 cross-chain surface; the in-L2 transfer / balance
 * surface lives on `TokenService`, which talks to the same contract.
 */
export class TokenBridgeService extends ServiceContractBase {
  // Retained for parity with the prior surface; the bridge holds balance state
  // directly post-consolidation so `tokenService` is no longer used by this
  // class for burn-authwit construction. Kept as a property so existing
  // construction sites stay green and downstream consumers can still reach
  // TokenService through the bridge service if needed.
  private tokenService: TokenService

  private constructor(wallet: ObsidionWallet, public account: Account, tokenService: TokenService) {
    super(DEFAULT_CONTRACTS.obsidionTokenBridge, wallet)
    this.tokenService = tokenService
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenService: TokenService,
    relayerUrl?: string,
  ): Promise<TokenBridgeService> {
    const service = new TokenBridgeService(wallet, account, tokenService)

    // Fetch the relayer's L2 sender address and register it so the PXE
    // can discover incoming claim notes from the bridge-relayer.
    if (relayerUrl) {
      try {
        const res = await fetch(`${relayerUrl}/relayer-address`)
        if (res.ok) {
          const { address } = await res.json()
          if (address) {
            await wallet.pxe.registerSender(AztecAddress.fromString(address))
            console.log(
              "[TokenBridgeService] Registered relayer as sender:",
              address.slice(0, 10) + "...",
            )
          }
        }
      } catch (err) {
        console.warn("[TokenBridgeService] Could not register relayer sender:", err)
      }
    }

    return service
  }

  /**
   * Exit tokens from L2 private balance to L1.
   * Burns tokens on L2 and emits an L2->L1 message for withdrawal on L1.
   *
   * Phase B (section 8.3 of the plan): post-consolidation the bridge holds the
   * balance state directly, so there is no cross-contract burn and no
   * `authwit_nonce`. The bridge's `withdraw(from, l1_recipient, amount)`
   * performs the burn internally and emits the L2->L1 message.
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

    // Merge caller-supplied operationId / kind onto sendOptions so they reach
    // `wallet.sendTx` via `interaction.send` (mirrors TokenService's pattern
    // for sendToken). The wallet override consumes them for op-id minting,
    // withProvingScope, persistPendingRecord, and the cancelled-local emit.
    const sendOptionsBase = await this.getSendOptions(userAccount.getAddress(), options)
    const sendOptions =
      options?.operationId !== undefined || options?.kind !== undefined
        ? {
            ...sendOptionsBase,
            ...(options?.operationId !== undefined ? { operationId: options.operationId } : {}),
            ...(options?.kind !== undefined ? { kind: options.kind } : {}),
          }
        : sendOptionsBase

    this.emitInit()

    const humanReadableAmount = await this.tokenService.formatAmount(rawAmount)

    // Pre-dispatch cancel gate (immediate-cancel-dismiss plan, 2026-05-12).
    // Closes the post-prep / pre-`withProvingScope` window. Mirrors the gate
    // in `TokenService.sendToken` and `PaylinkService.claimPaylink` /
    // `refundPaylink`. Caller (`useWithdrawFlow.submit`) discriminates the
    // resulting AbortError via `isPaylinkPreDispatchAbortError` and owns the
    // seed-record teardown.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const initFn = async () => {
      const interaction = bridgeContract.methods.withdraw(
        userAccount.getAddress(),
        l1Recipient,
        rawAmount,
      )
      return { interaction, amount: rawAmount, humanReadableAmount }
    }

    const buildResult = ({
      txHash,
      amount,
      humanReadableAmount,
      receipt,
    }: {
      txHash: string
      amount: bigint
      humanReadableAmount: string
      receipt: TxReceipt
    }) => ({
      txHash,
      amount,
      humanReadableAmount,
      l1Recipient: l1Recipient.toString(),
      blockNumber: receipt.blockNumber,
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
    })
  }

  /**
   * Deploy a fresh bridge instance. The post-consolidation bridge takes only
   * the L1 portal address; chain id is read from `context.chain_id()` at call
   * time (matches oxide). Returned bridge owns balance storage directly.
   */
  public async deployBridge(
    portal: EthAddress,
    options?: MethodOptions<{
      deployerAccount?: Account
    }>,
  ): Promise<ObsidionTokenBridgeContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account
    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    if (options?.profile) {
      const bridgeArtifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionTokenBridge,
      )
      const deployMethod = ObsidionTokenBridgeContract.deploy(this.wallet, bridgeArtifact, portal)
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const bridge = await this.deployContract([portal], {
      ...sendOptions,
      contractAddressSalt: Fr.random(),
      universalDeploy: true,
    })

    return bridge as ObsidionTokenBridgeContract
  }
}
