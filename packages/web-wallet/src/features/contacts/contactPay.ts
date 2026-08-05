/**
 * Send + request rails to a saved contact. Send is a sponsor-FPC-paid `TokenService.sendToken`
 * (web has no fee service, and unlike withdraw there is no ClaimFPC-sponsored transfer batch —
 * the registry's sponsorFPC is the only fee rail, mirroring the xmtp-bot's resolver) followed by
 * a best-effort XMTP transfer broadcast; the recipient's PXE scan is the fallback if XMTP misses.
 * Request is an XMTP announce, persisted to RequestStorage only on confirmed delivery.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import {
  ContractService,
  ObsidionFeeJuicePaymentMethod,
  nextOperationId,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import {
  RequestBroadcaster,
  TransactionStorage,
  TransferBroadcaster,
  resolveAssetConstants,
} from "@obsidion/front-core"
import { parseUnits } from "viem"
import { getConfig } from "../../config/env"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getRequestStorage } from "../../platform/xmtp/adapters"
import { getXmtpSender, getXmtpUiState } from "../../platform/xmtp/xmtpLifecycle"
import { resolveTagForCommit } from "./registryResolution"

export type PayStage = "resolving" | "proving" | "submitting"

export interface ContactPayDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
}

/** Registry sponsorFPC wrapped as the fee payer; fails loud where none is deployed (mainnet). */
async function sponsorFeeMethod(deps: ContactPayDeps): Promise<ObsidionFeeJuicePaymentMethod> {
  const fpcAddress = await deps.contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
  if (!fpcAddress) throw new Error("No sponsor FPC on this network — sends unavailable")
  const instance = await deps.wallet.node.getContract(fpcAddress)
  if (!instance) throw new Error(`Sponsor FPC not found on-chain at ${fpcAddress}`)
  const artifact = await deps.contractService.getArtifactForContract(DEFAULT_CONTRACTS.sponsorFPC)
  await deps.wallet.registerContract(instance, artifact)
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas: await deps.wallet.node.getCurrentMinFees(),
    gasLimits: Gas.from((await deps.wallet.node.getNodeInfo()).txsLimits.gas),
  })
  return new ObsidionFeeJuicePaymentMethod(fpcAddress, gasSettings)
}

function networkId(): string {
  return `aztec-${getConfig().network}`
}

async function resolveContact(tag: string) {
  const resolved = await resolveTagForCommit(tag)
  if (resolved.status !== "resolved") {
    throw new Error(
      resolved.status === "staleRollup"
        ? `@${tag} hasn't upgraded to the current network yet`
        : `@${tag} is no longer registered`,
    )
  }
  return resolved
}

/**
 * Send `amountDisplay` to the contact's registry-resolved L2 address, wait for the mine, record
 * the transaction (the contact chat + activity feed rebuild off it), and broadcast over XMTP.
 */
export async function sendToContact(
  deps: ContactPayDeps,
  args: { tag: string; senderTag: string; amountDisplay: string },
  onStage: (stage: PayStage) => void,
): Promise<{ txHash: string }> {
  onStage("resolving")
  const resolved = await resolveContact(args.tag)
  const [fee, token, resolveSpendMetadata] = await Promise.all([
    sponsorFeeMethod(deps),
    deps.tokenService.fetchTokenInformation(),
    deps.account.makeSpendMetadataResolver(),
  ])

  onStage("proving")
  const result = await deps.tokenService.sendToken(
    AztecAddress.fromStringUnsafe(resolved.l2Address),
    args.amountDisplay,
    {
      resolveSpendMetadata,
      // Correlates the TEE and prove benchmark legs → one tx_timing analytics event.
      operationId: nextOperationId("send"),
      sendOptions: { from: deps.account.getAddress(), fee: { paymentMethod: fee } },
    },
  )
  const txHash = await result.txHash
  onStage("submitting")

  // Best-effort broadcast, fired while the mine is awaited. Requires this tab to be the XMTP
  // leader; the on-chain TransferEvent remains the recipient's source of truth either way.
  const xmtp = getXmtpSender()
  if (xmtp) {
    const sentTx = (await result.sentTx) as { amount?: bigint }
    void new TransferBroadcaster(xmtp)
      .broadcast({
        recipientXmtpAddress: resolved.xmtpAddress,
        senderTag: args.senderTag,
        token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
        amountAtomic: (
          sentTx.amount ?? parseUnits(args.amountDisplay, token.decimals)
        ).toString(),
        networkId: networkId(),
        txHash,
      })
      .then((status) => {
        if (status.status !== "sent") console.warn("[contactPay] transfer broadcast", status)
      })
  }

  await result.txPromise
  const bold = resolveAssetConstants(getConfig().network).BOLD
  await TransactionStorage.get(new WebStorageAdapter()).addTokenTransaction(
    "send",
    {
      address: token.address,
      name: token.name,
      symbol: token.symbol,
      decimals: token.decimals,
      logo: bold.logo,
      price: bold.price,
      amount: Number(args.amountDisplay),
    },
    "success",
    txHash,
    resolved.l2Address,
  )
  return { txHash }
}

/** Announce a payment request over XMTP and persist the outgoing row on delivery. */
export async function requestFromContact(
  deps: Pick<ContactPayDeps, "tokenService">,
  args: { tag: string; requesterTag: string; amountDisplay: string },
): Promise<void> {
  const xmtp = getXmtpSender()
  if (!xmtp) {
    const state = getXmtpUiState()
    throw new Error(
      state === "another-tab"
        ? "Messaging is active in another zk.money tab — request from that tab, or close it and retry here"
        : state === "unsupported"
        ? "This browser can't run messaging, so requests are unavailable"
        : "Messaging is still starting up — try again in a moment",
    )
  }
  const resolved = await resolveContact(args.tag)
  const token = await deps.tokenService.fetchTokenInformation()
  const requestId = crypto.randomUUID()
  const amountAtomic = parseUnits(args.amountDisplay, token.decimals).toString()

  const status = await new RequestBroadcaster(xmtp).announce({
    recipientXmtpAddress: resolved.xmtpAddress,
    requestId,
    requesterTag: args.requesterTag,
    amountAtomic,
    token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
    networkId: networkId(),
  })
  if (status.status !== "sent") {
    throw new Error(
      status.status === "skipped"
        ? "This contact can't receive requests yet"
        : `Request delivery failed: ${status.reason}`,
    )
  }

  await getRequestStorage(new WebStorageAdapter()).add({
    id: requestId,
    contactTag: args.tag,
    amount: Number(args.amountDisplay),
    asset: token.symbol,
    direction: "outgoing",
    status: "pending",
    createdAt: Date.now(),
    kind: "contact",
    tokenAddress: token.address,
    amountAtomic,
    tokenDecimals: token.decimals,
    networkId: networkId(),
  })
}
