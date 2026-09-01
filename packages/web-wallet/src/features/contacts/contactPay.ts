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
  nextOperationId,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import {
  ContactStorage,
  RequestStorage,
  getActiveNetworkId,
  RequestBroadcaster,
  TransactionStorage,
  TransferBroadcaster,
  resolveAssetConstants,
  type Transaction,
} from "@obsidion/front-core"
import { parseUnits } from "viem"
import { QueueStatus } from "@obsidion/core/constants"
import {
  ProvingStage,
  provingProgress,
  type ProvingProgressEvent,
} from "@obsidion/proving-progress"
import { getConfig } from "../../config/env"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import {
  getXmtpSender,
  getXmtpUiState,
  xmtpUnavailableMessage,
} from "../../platform/xmtp/xmtpLifecycle"
import { maybeRefuelFpc } from "../fees/fpcRefuel"
import { claimSponsorContext, noteSubscribed } from "../onboarding/accountSetup"
import { runUserFlow } from "../provingGate"
import { resolveTagForCommit } from "./registryResolution"
import { fulfillLinkRequestById, fulfillRequestById } from "./requestActions"

export type PayStage = "resolving" | "proving" | "submitting"

export interface ContactPayDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  tokenService: TokenService
  contractService: ContractService
}

/**
 * The rollup address front-core published at boot — the wire value mobile compares on receive
 * (`packet.networkId !== rollupAddress` drops the packet). Every pay surface mounts post-boot.
 */
function networkId(): string {
  return getActiveNetworkId()!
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
 * Send `amountDisplay` to the contact's registry-resolved L2 address, wait for the mine, and
 * broadcast over XMTP.
 *
 * The transaction row is written before the proof rather than after the mine, and advanced in
 * place, because the flow hands off to the notification bar mid-flight and the contact chat is
 * where the user lands. Its three states are the tx's own: no hash while proving, the real hash the
 * wallet emits at `Mining` (computed from the proven tx just before submission) once it is in the
 * mempool, then `success`. The chat draws them as a spinner, one tick, two ticks.
 */
export function sendToContact(
  deps: ContactPayDeps,
  args: {
    tag: string
    senderTag: string
    amountDisplay: string
    expectedL2Address?: string
    note?: string
  },
  onStage: (stage: PayStage) => void,
): Promise<{ txHash: string }> {
  return runUserFlow(() => sendToContactFlow(deps, args, onStage))
}

async function sendToContactFlow(
  deps: ContactPayDeps,
  args: {
    tag: string
    senderTag: string
    amountDisplay: string
    expectedL2Address?: string
    note?: string
  },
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
    claimSponsorContext(deps),
    deps.tokenService.fetchTokenInformation(),
    deps.account.makeSpendMetadataResolver(),
  ])

  onStage("proving")
  // Correlates the TEE and prove benchmark legs → one tx_timing analytics event, and keys the row
  // this send advances (there is no txHash to key it by until the wallet reaches Mining).
  const operationId = nextOperationId("send")
  const store = TransactionStorage.get(webStorage)
  const walletAsset = resolveAssetConstants(getConfig().network).DAI
  const rowToken = {
    address: token.address,
    name: token.name,
    symbol: token.symbol,
    decimals: token.decimals,
    logo: walletAsset.logo,
    price: walletAsset.price,
    amount: Number(args.amountDisplay),
  }
  const patchRow = (updater: (tx: Transaction) => void) =>
    store.updateTransaction((tx) => tx.queueId === operationId, updater)

  await store.addTokenTransaction(
    "send",
    rowToken,
    "pending",
    undefined,
    resolved.l2Address,
    operationId,
    undefined,
    args.note,
  )
  const onMining = (event: ProvingProgressEvent) => {
    if (event.stage !== ProvingStage.Mining || event.operationId !== operationId) return
    const minedHash = event.txHash
    if (!minedHash) return
    void patchRow((tx) => {
      tx.txHash = minedHash
      tx.detailedStatus = QueueStatus.MINING
    })
  }
  provingProgress.on("stage-start", onMining)

  // Resolves on the L2 receipt: the sponsored rail owns simulate/attest/prove/submit as one step,
  // so there is no pre-mine handle to broadcast against.
  let result
  try {
    result = await deps.tokenService.sendTokenSponsored(
      AztecAddress.fromStringUnsafe(resolved.l2Address),
      args.amountDisplay,
      sponsor,
      { resolveSpendMetadata, userAccount: deps.account, operationId },
    )
  } catch (err) {
    await patchRow((tx) => {
      tx.status = "failed"
      tx.detailedStatus = QueueStatus.FAILED
      tx.error = err instanceof Error ? err.message : String(err)
    }).catch(() => {})
    throw err
  } finally {
    provingProgress.off("stage-start", onMining)
  }
  if (sponsor.subscribe) noteSubscribed(deps.account, sponsor.fpcAddress)
  maybeRefuelFpc({ ...deps, fpc: { address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact } })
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
        memo: args.note,
        txHash,
      })
      .then((status) => {
        if (status.status !== "sent") console.warn("[contactPay] transfer broadcast", status)
      })
  }

  await patchRow((tx) => {
    tx.status = "success"
    tx.txHash = txHash
    tx.detailedStatus = QueueStatus.SUCCESS
  })
  return { txHash }
}

/** Announce a payment request over XMTP and persist the outgoing row on delivery. */
export async function requestFromContact(
  deps: Pick<ContactPayDeps, "tokenService">,
  args: { tag: string; requesterTag: string; amountDisplay: string; note?: string },
): Promise<void> {
  const xmtp = getXmtpSender()
  if (!xmtp) {
    throw new Error(xmtpUnavailableMessage(getXmtpUiState()))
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
    note: args.note,
  })
  if (status.status !== "sent") {
    throw new Error(
      status.status === "skipped"
        ? "This contact can't receive requests yet"
        : `Request delivery failed: ${status.reason}`,
    )
  }

  await RequestStorage.get().add({
    id: requestId,
    contactTag: args.tag,
    amount: Number(args.amountDisplay),
    asset: token.symbol,
    direction: "outgoing",
    status: "pending",
    note: args.note,
    createdAt: Date.now(),
    kind: "contact",
    tokenAddress: token.address,
    amountAtomic,
    tokenDecimals: token.decimals,
    networkId: networkId(),
  })
}

export type ContactPayRequest = {
  id: string
  source?: "link"
  requesterAddress?: string
}

type RunContactPayArgs =
  | {
      mode: "send"
      deps: ContactPayDeps
      tag: string
      senderTag: string
      amountDisplay: string
      note?: string
      request?: ContactPayRequest
      saveUnsavedRequester?: boolean
    }
  | {
      mode: "request"
      deps: Pick<ContactPayDeps, "tokenService">
      tag: string
      senderTag: string
      amountDisplay: string
      note?: string
    }

/** Confirm-CTA body: send or request, then fulfill/save if this send closes a request. */
export async function runContactPay(
  args: RunContactPayArgs,
  onStage: (stage: PayStage) => void,
): Promise<{ txHash?: string }> {
  if (args.mode === "send") {
    const { txHash } = await sendToContact(
      args.deps,
      {
        tag: args.tag,
        senderTag: args.senderTag,
        amountDisplay: args.amountDisplay,
        expectedL2Address: args.request?.requesterAddress,
        note: args.note,
      },
      onStage,
    )
    if (args.request) {
      // Fire-and-forget, mirroring mobile: flip the local row + signal the requester, and
      // save an unsaved requester as a contact. The on-chain transfer is the fallback truth.
      // Link requests have no local row on the payer's device, so the link variant signals
      // with the packet's tag instead of requiring a stored row.
      if (args.request.source === "link") {
        void fulfillLinkRequestById(args.request.id, txHash, args.tag).catch(console.warn)
      } else {
        void fulfillRequestById(args.request.id, txHash).catch(console.warn)
      }
      if (args.saveUnsavedRequester) {
        void resolveTagForCommit(args.tag)
          .then(async (r) => {
            if (r.status === "resolved") {
              await ContactStorage.get().addEntry({
                name: args.tag,
                address: r.l2Address,
                verified: true,
                tag: args.tag,
              })
            }
          })
          .catch(console.warn)
      }
    }
    return { txHash }
  }
  onStage("submitting")
  await requestFromContact(args.deps, {
    tag: args.tag,
    requesterTag: args.senderTag,
    amountDisplay: args.amountDisplay,
    note: args.note,
  })
  return {}
}
