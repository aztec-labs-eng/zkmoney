import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { formatUnits, parseUnits } from "viem"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import {
  ContractName,
  DEFAULT_CONTRACTS,
  ObsidionTokenBridgeContract,
} from "@obsidion/contracts"
import { DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/core/constants"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { makePaylinkPreDispatchAbortError } from "../obsidion/cancel/abort.js"

export type Token = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo?: string
}

/**
 * Static token metadata. Phase B of the oxide-interop refactor
 * (docs/plans/oxide-interop-refactor.md section 8.2) consolidates the bridge
 * + token into a single contract. The consolidated bridge does not expose
 * `name()` / `symbol()` / `decimals()` on-chain; metadata is sourced from
 * this table per `ContractName`. USDC / DAI / WETH all share the same
 * bridge artifact and are distinguished by their deployed address.
 */
const TOKEN_METADATA: Record<string, Omit<Token, "address">> = {
  USDC: { name: "USD Coin", symbol: "USDC", decimals: USDC_DECIMALS },
  DAI: { name: "Dai Stablecoin", symbol: "DAI", decimals: DEFAULT_DECIMALS },
  WETH: { name: "Wrapped Ether", symbol: "WETH", decimals: DEFAULT_DECIMALS },
}

const getStaticTokenMetadata = (name: ContractName): Omit<Token, "address"> => {
  return (
    TOKEN_METADATA[name] ?? {
      name: String(name),
      symbol: String(name),
      decimals: DEFAULT_DECIMALS,
    }
  )
}

/**
 * TokenService — user-facing wrapper around the consolidated L2 bridge for
 * private balance + transfer operations (Phase B of the oxide-interop
 * refactor). Talks to `ObsidionTokenBridgeContract` directly.
 */
export class TokenService extends ServiceContractBase {
  private tokenInfo?: Token
  private bridgeContract?: ObsidionTokenBridgeContract

  private constructor(wallet: ObsidionWallet, public account: Account, tokenName: ContractName) {
    super(tokenName, wallet)
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenName: ContractName = "USDC",
    contractAddress?: AztecAddress,
  ): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    const service = new TokenService(wallet, account, tokenName)
    await service.ensureContractsRegistered()

    if (contractAddress) {
      service.contractAddress = contractAddress
    } else {
      // Try to resolve existing address
      try {
        const address = await service.getContractAddress()
        service.contractAddress = address
      } catch {
        // Token not deployed yet — that's OK for deploy scenarios
      }
    }

    return service
  }

  // ============================================================
  // PUBLIC LIFECYCLE / SETUP
  // ============================================================

  public get tokenAddress(): AztecAddress {
    if (!this.contractAddress) {
      throw new Error(`Token ${this.contractName} not deployed or address not set`)
    }
    return this.contractAddress
  }

  public async setAccount(account: Account) {
    const holderAccount = (await this.wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    this.account = account
  }

  private requireTokenAddress(): AztecAddress {
    if (!this.contractAddress) {
      throw new Error(`Token ${this.contractName} not deployed or address not set`)
    }
    return this.contractAddress
  }

  private async requireBridgeContract(): Promise<ObsidionTokenBridgeContract> {
    if (!this.bridgeContract) {
      const address = this.requireTokenAddress()
      const contract = await this.getContract(address)
      this.bridgeContract = contract as ObsidionTokenBridgeContract
    }
    return this.bridgeContract
  }

  // ============================================================
  // PUBLIC QUERY OPERATIONS
  // ============================================================

  public async getBalance(userAccount: Account = this.account): Promise<bigint> {
    try {
      const bridgeContract = await this.requireBridgeContract()
      const simulationResult = await bridgeContract.methods
        .balance_of_private(userAccount.getAddress())
        .simulate({
          from: userAccount.getAddress(),
        })
      return BigInt(simulationResult.result.toString())
    } catch (error) {
      throw new Error(`Failed to get private balance for ${this.requireTokenAddress()}: ${error}`)
    }
  }

  /**
   * Token metadata. Post-consolidation (Phase B) the bridge does not expose
   * name/symbol/decimals on-chain; we source these from a static table keyed
   * by `ContractName`. The address comes from `requireTokenAddress()`.
   */
  public async fetchTokenInformation(): Promise<Token> {
    if (!this.wallet || !this.account) {
      throw new Error("PXE or Aztec Node or Obsidion Account not initialized")
    }

    if (this.tokenInfo) {
      return this.tokenInfo
    }

    const address = this.requireTokenAddress()
    const meta = getStaticTokenMetadata(this.contractName)

    this.tokenInfo = {
      address: address.toString(),
      ...meta,
    }

    return this.tokenInfo
  }

  // ============================================================
  // PUBLIC WRITE OPERATIONS
  // ============================================================

  public async sendToken(
    recipient: AztecAddress,
    amount: string,
    options?: MethodOptions<{
      userAccount?: Account
      useRawAmount?: boolean
    }>,
  ) {
    this.assertPositiveAmount(amount, "Send")
    this.emitInit()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const bridgeContract = await this.requireBridgeContract()

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    // Merge the caller-supplied `operationId` (U1: async-send plan) onto the
    // send options so it lands on `wallet.sendTx`'s opts via `interaction.send`.
    // `ServiceBase.sendAndWait` spreads `options.sendOptions` into the wallet
    // call; the op id has to live on the same object that gets spread.
    const sendOptionsBase = await this.getSendOptions(userAccount.getAddress(), options)
    const sendOptions =
      options?.operationId !== undefined
        ? { ...sendOptionsBase, operationId: options.operationId }
        : sendOptionsBase

    const humanReadableAmount = await this.formatAmount(rawAmount)

    // Pre-dispatch cancel gate (immediate-cancel-dismiss plan, 2026-05-12).
    // Closes the post-prep / pre-`withProvingScope` window where a Cancel
    // tap would otherwise let the wallet dispatch a visibly-cancelled send.
    // Mirrors the gate in `PaylinkService.claimPaylink` / `refundPaylink`.
    // Caller (`useTokenAction.sendToken` → `usePaymentFlow.handleConfirmSend`)
    // discriminates the resulting AbortError via `isPaylinkPreDispatchAbortError`
    // and owns the synth-row terminalize.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const initFn = async () => {
      // Phase B (section 8.2): consolidated bridge owns balances directly, so
      // private transfer routes through `transfer(from, to, amount)` on the
      // bridge contract — no `nonce`, no cross-contract authwit path.
      const interaction = bridgeContract.methods.transfer(
        userAccount.getAddress(),
        recipient,
        rawAmount,
      )

      return { interaction, amount: rawAmount, humanReadableAmount, recipient }
    }

    const buildResult = ({
      txHash,
      receipt,
      amount,
      humanReadableAmount,
      recipient,
    }: {
      txHash: string
      receipt: unknown
      amount: bigint
      humanReadableAmount: string
      recipient: AztecAddress
    }) => ({
      txHash,
      receipt,
      amount,
      humanReadableAmount,
      recipient: recipient.toString(),
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  // ============================================================
  // PUBLIC DEPLOY OPERATIONS
  // ============================================================

  /**
   * Deploy a fresh bridge instance under this `TokenService`'s configured
   * `ContractName`. Phase B (section 8.2) consolidates token + bridge; the
   * resulting contract IS the token from the SDK's point of view. Decimals /
   * name / symbol are sourced from the static metadata table — they are not
   * stored on-chain.
   */
  public async deployToken(
    portal: EthAddress,
    options?: MethodOptions<{
      deployerAccount?: Account
    }>,
  ): Promise<ObsidionTokenBridgeContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account
    const bridgeArtifact = await this.contractService.getArtifactForContract(this.contractName)
    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    if (options?.profile) {
      const deployMethod = ObsidionTokenBridgeContract.deploy(this.wallet, bridgeArtifact, portal)
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const deploy = await ObsidionTokenBridgeContract.deploy(
      this.wallet,
      bridgeArtifact,
      portal,
    ).send({
      contractAddressSalt: Fr.random(),
      universalDeploy: true,
      ...sendOptions,
    })

    this.bridgeContract = deploy.contract as ObsidionTokenBridgeContract
    this.contractAddress = this.bridgeContract.address

    await this.contractService.setContractAddress(this.contractName, this.bridgeContract.address)

    return this.bridgeContract
  }

  // ============================================================
  // PUBLIC UTILITIES
  // ============================================================

  public async parseAmount(amount: string | number): Promise<bigint> {
    const tokenInfo = await this.fetchTokenInformation()
    try {
      return parseUnits(amount.toString(), tokenInfo.decimals)
    } catch {
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  public async formatAmount(amount: bigint | number): Promise<string> {
    const tokenInfo = await this.fetchTokenInformation()
    try {
      return formatUnits(BigInt(amount), tokenInfo.decimals)
    } catch {
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  // ============================================================
  // PRIVATE HELPERS
  // ============================================================

  private assertPositiveAmount(amount: string | number | bigint, operation: string): void {
    const numAmount = typeof amount === "bigint" ? amount : Number(amount)
    if (numAmount <= 0) {
      throw new Error(`${operation} amount must be greater than zero`)
    }
  }

  // ============================================================
  // PAYLINK CONSTRUCTION HELPERS (Phase B compat seam — see docs/plans/
  // oxide-interop-refactor.md section 5: paylink-driven transfer needs a
  // contract-side redesign in a follow-up phase. The consolidated bridge's
  // `transfer` asserts `from == msg_sender`, so the authwit produced here
  // will not satisfy on-chain checks for cross-contract paylink flows. The
  // method stays on the surface for compile-time compatibility; PaylinkService
  // migration is Phase D scope.)
  // ============================================================

  /**
   * @deprecated Post-consolidation the bridge's `transfer(from, to, amount)`
   * requires `from == msg_sender`, so this authwit will not validate when
   * called from a different contract. Retained for Phase B build compatibility
   * with `PaylinkService`; replace with a paylink-redesign path in Phase D.
   */
  public async constructTransferCallAuthwit(
    amount: bigint,
    sender: AztecAddress,
    contractAddress: AztecAddress,
  ): Promise<AuthWitness> {
    const bridgeContract = await this.requireBridgeContract()

    const transferCall = bridgeContract.methods.transfer(sender, contractAddress, amount)

    const authwit = await this.wallet.createAuthWit(sender, {
      caller: contractAddress,
      call: await transferCall.getFunctionCall(),
    })

    return authwit
  }
}

// Re-export for parity with the prior surface — callers that imported
// `DEFAULT_CONTRACTS` from this module still resolve.
export { DEFAULT_CONTRACTS }
