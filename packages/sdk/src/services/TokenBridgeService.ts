import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { TxReceipt } from "@aztec/stdlib/tx"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { DEFAULT_CONTRACTS, AssertedTokenContract } from "@obsidion/contracts"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { TokenService } from "./TokenService.js"
import { makePaylinkPreDispatchAbortError } from "../obsidion/cancel/abort.js"
import { submit } from "@oxide/oxide-client/l2_operations.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { TeeSigner } from "@oxide/tee/types.js"

/**
 * Service wrapping the consolidated L2 bridge contract. The bridge owns the
 * token balance state directly. This service exposes the L1<->L2 cross-chain
 * surface; the in-L2 transfer / balance surface lives on `TokenService`,
 * which talks to the same contract.
 */
export class TokenBridgeService extends ServiceContractBase {
  // The bridge holds balance state directly, so `tokenService` isn't used by
  // this class for burn-authwit construction. Kept as a property so existing
  // construction sites stay green and downstream consumers can still reach
  // TokenService through the bridge service if needed.
  private tokenService: TokenService

  private constructor(
    wallet: ObsidionWallet,
    public account: Account,
    tokenService: TokenService,
    teeSigner?: TeeSigner,
  ) {
    super(DEFAULT_CONTRACTS.assertedToken, wallet, undefined, undefined, undefined, teeSigner)
    this.tokenService = tokenService
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenService: TokenService,
    relayerUrl?: string,
    teeSigner?: TeeSigner,
  ): Promise<TokenBridgeService> {
    const service = new TokenBridgeService(wallet, account, tokenService, teeSigner)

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
   * The consolidated bridge holds the balance state directly, so there is no
   * cross-contract burn and no `authwit_nonce`. The bridge's
   * `withdraw(from, l1_recipient, amount)` performs the burn internally and
   * emits the L2->L1 message.
   */
  public async exitToL1Private(
    l1Recipient: EthAddress,
    amount: string,
    options?: MethodOptions<{
      userAccount?: Account
      useRawAmount?: boolean
      /**
       * Resolves spend metadata for each nullified note the TEE will sign
       * over. Production (mobile/web) callers obtain this via
       * `ObsidionAccountContractManager.makeSpendMetadataResolver()`. Test
       * fixtures bind it directly to `buildSpendMetadata` from
       * `@oxide/oxide-client` for Schnorr-fixture accounts. Required because
       * `withdraw` always nullifies spending notes.
       */
      resolveSpendMetadata?: SpendMetadataResolver
    }>,
  ) {
    await this.ensureContractsRegistered()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const bridgeContract = (await this.getContract()) as AssertedTokenContract
    const rawAmount = useRawAmount ? BigInt(amount) : await this.tokenService.parseAmount(amount)

    // Merge caller-supplied operationId / kind onto sendOptions. NOTE:
    // routing through oxide's `submit()` means the underlying BatchCall.send
    // bypasses `wallet.sendTx`, so the wallet-override's op-id minting /
    // withProvingScope / persistPendingRecord / cancelled-local emit machinery
    // does NOT fire for this flow. The merged options are still forwarded for
    // metadata consistency and to expose the fee payment method to submit().
    // See `ServiceBase.submitAndWait` for the full follow-up TODO.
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
    // Closes the post-prep / pre-dispatch window. Mirrors the gate in
    // `TokenService.sendToken` and `PaylinkService.claimPaylink` /
    // `refundPaylink`. Caller (`useWithdrawFlow.submit`) discriminates the
    // resulting AbortError via `isPaylinkPreDispatchAbortError` and owns the
    // seed-record teardown. Fires before `submit()` runs so a tap during
    // simulate/sign is still honored at the boundary, even though
    // post-prove cancel inside the submit pipeline is no longer wired.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const teeSigner = this.getTeeSigner()
    const resolveSpendMetadata = options?.resolveSpendMetadata
    if (!resolveSpendMetadata) {
      throw new Error(
        "[TokenBridgeService.exitToL1Private] `resolveSpendMetadata` is required: withdraw nullifies notes, and oxide's submit() needs a resolver to hydrate them for TEE signing. Pass `accountManager.makeSpendMetadataResolver()` (ObsidionAccount) or `buildSpendMetadata`-backed resolver (Schnorr fixtures).",
      )
    }

    const paymentMethod = sendOptions.fee?.paymentMethod as
      | SponsoredFeePaymentMethod
      | undefined

    const submitFn = async () => {
      const { receipt } = await submit(
        {
          wallet: this.wallet,
          node: this.wallet.node,
          paymentMethod,
        },
        userAccount.getAddress(),
        {
          contract: bridgeContract,
          signer: teeSigner,
          operations: [
            {
              kind: "withdraw",
              from: userAccount.getAddress(),
              l1Recipient,
              amount: rawAmount,
            },
          ],
          resolveSpendMetadata,
        },
      )
      return { receipt, amount: rawAmount, humanReadableAmount }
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

    return this.submitAndWait(submitFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
      kind: options?.kind,
    })
  }

  /**
   * @deprecated The pre-oxide `ObsidionTokenBridge.drip_to_private` faucet
   * helper has no equivalent on the vendored `AssertedTokenContract` (the
   * bridge only exposes claim / transfer / withdraw). The hook chain
   * `useFaucetFlow` → `useFaucet` → `dripToken` is retained on the surface
   * so consumers compile; calling this method throws so production code
   * fails loud rather than silently faucetting via a missing path.
   * Follow-up: route the faucet through a relayer-side mint or a dedicated
   * test-only contract when the production faucet flow is re-designed.
   */
  public async dripToken(
    _amount: string,
    _options?: MethodOptions<{ userAccount?: Account }>,
  ): Promise<{ txHash: Promise<string>; txPromise: Promise<{ txHash: string }> }> {
    throw new Error(
      "[TokenBridgeService.dripToken] Faucet drip is not available on the AssertedTokenContract bridge. The pre-oxide `drip_to_private` path was removed; rewire useFaucetFlow against a relayer-side faucet endpoint or a dedicated test-only contract.",
    )
  }

  /**
   * Deploy a fresh bridge instance. The consolidated bridge takes only the L1
   * portal address; chain id is read from `context.chain_id()` at call time
   * (matches oxide). Returned bridge owns balance storage directly.
   */
  public async deployBridge(
    portal: EthAddress,
    name: string,
    symbol: string,
    decimals: number,
    minter: AztecAddress,
    admin: AztecAddress,
    options?: MethodOptions<{
      deployerAccount?: Account
    }>,
  ): Promise<AssertedTokenContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account
    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    if (options?.profile) {
      const bridgeArtifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      const deployMethod = AssertedTokenContract.deploy(
        this.wallet,
        bridgeArtifact,
        portal,
        name,
        symbol,
        decimals,
        minter,
        admin,
      )
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const bridge = await this.deployContract(
      [portal, name, symbol, decimals, minter, admin],
      sendOptions,
      {
        salt: Fr.random(),
        universalDeploy: true,
      },
    )

    return bridge as AssertedTokenContract
  }
}
