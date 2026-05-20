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

export class TokenBridgeService extends ServiceContractBase {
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
    relayerHeaders?: Record<string, string>,
  ): Promise<TokenBridgeService> {
    const service = new TokenBridgeService(wallet, account, tokenService)

    // Fetch the relayer's L2 sender address and register it so the PXE
    // can discover incoming claim_private notes from the bridge-relayer.
    if (relayerUrl) {
      try {
        const res = await fetch(`${relayerUrl}/relayer-address`, {
          headers: relayerHeaders,
        })
        if (res.ok) {
          const { address } = await res.json()
          if (address) {
            await wallet.pxe.registerSender(AztecAddress.fromString(address))
            console.log("[TokenBridgeService] Registered relayer as sender:", address.slice(0, 10) + "...")
          }
        }
      } catch (err) {
        console.warn("[TokenBridgeService] Could not register relayer sender:", err)
      }
    }

    return service
  }

  public async setToken(
    tokenAddress: AztecAddress,
    options?: MethodOptions<{
      userAccount?: Account
    }>,
  ) {
    await this.ensureContractsRegistered()
    const userAccount = options?.userAccount ?? this.account
    const bridgeContract = (await this.getContract()) as ObsidionTokenBridgeContract
    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)
    await bridgeContract.methods.set_token(tokenAddress).send(sendOptions)
  }

  public async dripToken(
    amount: string,
    options?: MethodOptions<{
      userAccount?: Account
    }>,
  ) {
    await this.ensureContractsRegistered()

    const numAmount = Number(amount)
    if (isNaN(numAmount) || numAmount <= 0) {
      throw new Error("Drip amount must be greater than zero")
    }

    const userAccount = options?.userAccount ?? this.account

    const bridgeContract = (await this.getContract()) as ObsidionTokenBridgeContract

    const rawAmount = await this.tokenService.parseAmount(amount)
    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    this.emitInit()

    const initFn = async () => {
      const interaction = bridgeContract.methods.drip_to_private(rawAmount)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Exit tokens from L2 private balance to L1.
   * Burns tokens on L2 and emits an L2→L1 message for withdrawal on L1.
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

    // Fresh nonce per call — the authwit's nullifier is derived from the inner
    // hash of the burn call, so reusing nonce=0 across two identical-amount
    // withdrawals emits a duplicate nullifier and the second tx reverts with
    // "Existing nullifier". Must match between the authwit and the bridge call.
    const authwitNonce = Fr.random()

    const authwit = await this.tokenService.constructBurnCallAuthwit(
      userAccount.getAddress(),
      rawAmount,
      bridgeContract.address,
      authwitNonce,
    )

    const sendOptionsBase = await this.getSendOptions(userAccount.getAddress(), options)
    sendOptionsBase.authWitnesses = [...(sendOptionsBase.authWitnesses ?? []), authwit]
    // Merge caller-supplied operationId / kind onto sendOptions so they reach
    // `wallet.sendTx` via `interaction.send` (mirrors TokenService's pattern
    // for sendToken). The wallet override consumes them for op-id minting,
    // withProvingScope, persistPendingRecord, and the cancelled-local emit.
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
      const interaction = bridgeContract.methods.exit_to_l1_private(
        l1Recipient,
        rawAmount,
        authwitNonce,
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

  public async deployBridge(
    admin: AztecAddress,
    portal: EthAddress,
    l1ChainId: bigint,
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
      const deployMethod = ObsidionTokenBridgeContract.deploy(
        this.wallet,
        bridgeArtifact,
        admin,
        portal,
        l1ChainId,
      )
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const bridge = await this.deployContract([admin, portal, l1ChainId], sendOptions, {
      salt: Fr.random(),
      universalDeploy: true,
    })

    return bridge as ObsidionTokenBridgeContract
  }
}
