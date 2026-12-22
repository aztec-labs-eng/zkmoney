import type { Pace } from "@obsidion/core/cadence"
import { bestEffort } from "@obsidion/core/errors"
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  parseAbi,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  WalletError,
  type SipaDeposit,
  type SipaDeposits,
  type DepositDisplayFacts,
  type DepositTokenOption,
  type L1TokenBalance,
  L1_RECEIPT_POLL_MS,
  requireTupleField,
  type L1Clients,
  type L1Exits,
  type PageChainConfig,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import type { DepositAddress } from "../../sipa/depositTarget"
import type { DepositStage } from "../../deposit/depositStart"
import copy from "../../deposit/fundDeposit.copy"

const SANDBOX_MINT_ABI = parseAbi(["function mint(address to, uint256 amount)"])

export function depositWindowError(
  amount: bigint,
  fee: bigint,
  decimals: number,
  symbol: string,
  txAmountCap: bigint,
  capDecimals: number,
): WalletError | undefined {
  if (amount <= fee)
    return new WalletError("deposit.belowFee", undefined, {
      data: { fee: formatUnits(fee, decimals), symbol },
    })
  const capDisplay = formatUnits(txAmountCap, capDecimals)
  if (amount - fee > parseUnits(capDisplay, decimals)) return new WalletError("deposit.overCap")
  return undefined
}

export type FundingStamp = Pick<SipaDeposit, "fundingTxHash" | "walletName" | "walletAddress"> &
  Partial<Pick<SipaDeposit, "tokenSymbol">> & {
    fundingTxHash: Hex
  }

async function confirmed(
  publicClient: Pick<PublicClient, "waitForTransactionReceipt">,
  hash: Hex,
  pollingInterval: number,
): Promise<void> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval })
  if (receipt.status !== "success")
    throw new WalletError("deposit.fundingReverted", undefined, { data: { hash } })
}

export interface FundDepositParams {
  target: DepositAddress
  amountDisplay: string
  from?: Hex
  walletName?: string
  tokenSymbol?: string
  token?: { address: Address; decimals: number; settlesIn?: Address }
  mint?: boolean
  record?: boolean
  onStage?: (stage: DepositStage) => void
  onSubmitted?: (txHash: Hex) => void
  onBrowserSubmit?: (submitUrl: string) => void
  preflight: (fresh: { feeDisplay: string }) => Promise<void>
  beforeApprove?: (submission: string) => Promise<void>
  beforeSend?: () => Promise<void>
}

const BROWSER = "browser:"

export const browserSubmission = () => `${BROWSER}${crypto.randomUUID()}`

export function holdEnds(
  submission: string,
  e: unknown,
  platform: Pick<WalletPlatform, "l1Wallet">,
): boolean {
  if (submission.startsWith(BROWSER)) return platform.l1Wallet.isRejection(e)
  return !(e instanceof WalletError && e.code === "desktop.sendUnresolved")
}

export interface FundDepositDeps {
  deposits: Pick<SipaDeposits, "apply">
  wakeBroadcasts(): void
  tuple(): Promise<OxideEnvTuple>
  publicClient: Pick<PublicClient, "waitForTransactionReceipt">
  pace: Pick<Pace, "foreignMs">
  config: Pick<PageChainConfig, "l1ChainId" | "l1Chain">
  tokenMetadata(token: Address): Promise<{ symbol: string; decimals: number }>
  displayFacts(token?: Pick<DepositTokenOption, "settlesIn">): Promise<DepositDisplayFacts>
  balance(account: Address, token: Address): Promise<L1TokenBalance>
  l1Clients: (chainId: number, from?: Hex) => Promise<L1Clients>
  desktop: Pick<L1Exits, "viaHelperPage" | "helperPageTransfer">
}

export async function fundDeposit(
  params: FundDepositParams,
  deps: FundDepositDeps,
): Promise<{ txHash: Hex; address: Address; name: string } | { shortfall: L1TokenBalance }> {
  const { config, publicClient } = deps
  const receiptPoll = deps.pace.foreignMs(L1_RECEIPT_POLL_MS)
  const onStage = params.onStage ?? (() => {})
  const { address, name } = params.target
  const pinned = requireTupleField(await deps.tuple(), "token") as Address
  const meta = await deps.tokenMetadata(pinned)
  const token = params.token?.address ?? pinned
  const decimals = params.token?.decimals ?? meta.decimals
  const amount = parseUnits(params.amountDisplay, decimals)

  const {
    fee: feeDisplay,
    txAmountCap: cap,
    token: rowToken,
  } = await deps.displayFacts(
    params.token?.settlesIn ? { settlesIn: params.token.settlesIn } : undefined,
  )
  const outside = depositWindowError(
    amount,
    parseUnits(feeDisplay, decimals),
    decimals,
    params.tokenSymbol ?? meta.symbol,
    cap,
    (await deps.tokenMetadata(rowToken)).decimals,
  )
  if (outside) throw outside

  const stampFunding = async (stamp: FundingStamp) => {
    await bestEffort(
      "storage.unavailable",
      deps.deposits.apply(address, {
        type: "fundingSent",
        fields: { ...stamp, funding: "plain" },
      }),
    )
    deps.wakeBroadcasts()
  }

  if (deps.desktop.viaHelperPage()) {
    if (params.mint) throw new WalletError("deposit.mintUnavailable")
    await params.preflight({ feeDisplay })
    onStage("awaiting-browser")
    const txHash = await deps.desktop.helperPageTransfer({
      onHelperOpened: params.onBrowserSubmit,
      recheck: () => params.preflight({ feeDisplay }),
      beforeApprove: params.beforeApprove,
      tx: {
        to: token,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [address, amount],
        }),
        chainId: config.l1ChainId,
      },
      display: {
        title: copy.title,
        lines: [
          [copy.amount, `${params.amountDisplay} ${params.tokenSymbol ?? meta.symbol}`],
          [copy.depositAddress, address],
          [copy.tokenContract, token],
          [copy.network, config.l1Chain.name],
          [copy.capacity, copy.capacityNote],
        ],
      },
    })
    onStage("confirming")
    params.onSubmitted?.(txHash)
    await confirmed(publicClient, txHash, receiptPoll)
    if (params.record !== false)
      await stampFunding({
        fundingTxHash: txHash,
        walletName: params.walletName,
        tokenSymbol: params.tokenSymbol,
      })
    onStage("done")
    return { txHash, address, name }
  }

  onStage("connecting")
  const { walletClient, account, chain } = await deps.l1Clients(config.l1ChainId, params.from)

  if (params.mint) {
    onStage("minting")
    const mintHash = await walletClient.writeContract({
      address: token,
      abi: SANDBOX_MINT_ABI,
      functionName: "mint",
      args: [account, amount],
      account,
      chain,
    })
    await publicClient.waitForTransactionReceipt({
      hash: mintHash,
      pollingInterval: receiptPoll,
    })
  }

  const balance = await deps.balance(account, token)
  if (balance.raw < amount) return { shortfall: balance }
  await params.preflight({ feeDisplay })
  await params.beforeSend?.()

  onStage("sending")
  const txHash = await walletClient.writeContract({
    address: token,
    abi: erc20Abi,
    functionName: "transfer",
    args: [address, amount],
    account,
    chain,
  })
  onStage("confirming")
  params.onSubmitted?.(txHash)
  await confirmed(publicClient, txHash, receiptPoll)
  if (params.record !== false)
    await stampFunding({
      fundingTxHash: txHash,
      walletName: params.walletName,
      walletAddress: account,
      tokenSymbol: params.tokenSymbol,
    })
  onStage("done")
  return { txHash, address, name }
}
