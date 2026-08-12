/**
 * Send + request rails to a saved contact. Send is a ClaimFPC-sponsored
 * `TokenService.sendTokenSponsored` — the same gasless rail as withdraw and paylink, so a first-ever
 * send folds the subscription (and account setup) into its own batch — followed by a best-effort
 * XMTP transfer broadcast; the recipient's PXE scan is the fallback if XMTP misses. Request is an
 * XMTP announce, persisted to RequestStorage only on confirmed delivery.
 */
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  ContractService,
  loadClaimFpcPolicy,
  nextOperationId,
  type ClaimSponsorContext,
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
import { noteSubscribed, subscribeContext } from "../onboarding/accountSetup"
import { resolveTagForCommit } from "./registryResolution"

export type PayStage = "resolving" | "proving" | "submitting"

export interface ContactPayDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
}

/** ClaimFPC coordinates + the subscribe leg when the live FPC lacks one (see accountSetup.ts). */
async function sponsorContext(deps: ContactPayDeps): Promise<ClaimSponsorContext> {
  const [{ policy, fpcAddress }, fpcArtifact] = await Promise.all([
    loadClaimFpcPolicy(deps.contractService),
    deps.contractService.getArtifactForContract(DEFAULT_CONTRACTS.claimFpc),
  ])
  if (!fpcAddress) throw new Error("No ClaimFPC on this network — sends unavailable")
  return {
    fpcAddress,
    fpcArtifact,
    policy,
    subscribe: await subscribeContext({
      wallet: deps.wallet,
      account: deps.account,
      config: getConfig(),
      fpcAddress,
      fpcArtifact,
    }),
  }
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
  args: { tag: string; senderTag: string; amountDisplay: string; expectedL2Address?: string },
  onStage: (stage: PayStage) => void,
): Promise<{ txHash: string }> {
  onStage("resolving")
  const resolved = await resolveContact(args.tag)
  // requesterAddress pin from a v3 request link: the tag must still resolve to
  // the address the link was minted for, or the funds go to a re-registered tag.
  if (
    args.expectedL2Address &&
    resolved.l2Address.toLowerCase() !== args.expectedL2Address.toLowerCase()
  ) {
    throw new Error(`@${args.tag} no longer matches this payment request — payment cancelled`)
  }
  const [sponsor, token, resolveSpendMetadata] = await Promise.all([
    sponsorContext(deps),
    deps.tokenService.fetchTokenInformation(),
    deps.account.makeSpendMetadataResolver(),
  ])

  onStage("proving")
  // Resolves on the L2 receipt: the sponsored rail owns simulate/attest/prove/submit as one step,
  // so there is no pre-mine handle to broadcast against.
  const result = await deps.tokenService.sendTokenSponsored(
    AztecAddress.fromStringUnsafe(resolved.l2Address),
    args.amountDisplay,
    sponsor,
    {
      resolveSpendMetadata,
      userAccount: deps.account,
      // Correlates the TEE and prove benchmark legs → one tx_timing analytics event.
      operationId: nextOperationId("send"),
    },
  )
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
  const txHash = result.txHash
  onStage("submitting")

  // Best-effort broadcast. Requires this tab to be the XMTP leader; the on-chain TransferEvent
  // remains the recipient's source of truth either way.
  const xmtp = getXmtpSender()
  if (xmtp) {
    void new TransferBroadcaster(xmtp)
      .broadcast({
        recipientXmtpAddress: resolved.xmtpAddress,
        senderTag: args.senderTag,
        token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
        amountAtomic: result.amount.toString(),
        networkId: networkId(),
        txHash,
      })
      .then((status) => {
        if (status.status !== "sent") console.warn("[contactPay] transfer broadcast", status)
      })
  }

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
