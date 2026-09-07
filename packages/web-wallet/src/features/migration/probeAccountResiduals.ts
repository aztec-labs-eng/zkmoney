/**
 * Session wiring for historic residual detection: fetch `versions.<v>.history[]`, bind the
 * unlocked wallet's stealth key / PXE / L1 client, and run `probeHistoricResiduals`. Returns
 * null when there is no history or the wallet is locked.
 *
 * Also drives the pending-paylink lane: every still-escrowed historic paylink the probe finds is
 * recorded, and the stored records are reconciled against chain time — first before the manifest
 * is consulted, so a reminder still fires once the retired deployment is delisted, and again after
 * recording, so a link found already expired is announced this boot.
 */
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  AppNotificationStore,
  type CheckSpent,
  deriveRefundableSipaSources,
  deriveStealthKey,
  PendingPaylinkMigrationService,
  PendingPaylinkMigrationStore,
  setupSipaDiscovery,
  TransactionStorage,
  WithdrawalStorage,
} from "@obsidion/front-core"
import {
  fetchSipaNotes,
  getSipaBroadcasterArtifact,
  IntraRollupMigrationService,
  isSipaDepositClaimed,
  SIPABroadcasterContract,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { erc20Abi, type Address } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { latestChainSeconds } from "../paylink/chainTime"
import { findDeployBlock } from "./findDeployBlock"
import {
  countPendingWithdrawals,
  probeHistoricResiduals,
  type HistoricResidualSummary,
} from "./historicResiduals"

function pendingPaylinkLane(wallet: ObsidionWallet, checkSpent?: CheckSpent) {
  const transactions = TransactionStorage.get(webStorage)
  const pendingPaylinks = new PendingPaylinkMigrationService({
    store: PendingPaylinkMigrationStore.get(webStorage),
    notificationStore: AppNotificationStore.get(webStorage),
    accountTransactions: () => transactions.getTransactions(),
    checkSpent,
  })
  // Claim windows are chain timestamps. An unreadable tip leaves records waiting for the next boot
  // rather than judging them by a wall clock that can run ahead of L2 time.
  const chainSec = () => latestChainSeconds(wallet.node).catch(() => null)
  const reconcile = async (sec: number | null) => {
    if (sec != null) await pendingPaylinks.reconcile(sec)
  }
  return { transactions, pendingPaylinks, chainSec, reconcile }
}

/** The cheap half of the probe: no L1 scan. Runs whenever the spent check becomes available. */
export async function reconcilePendingPaylinks(
  wallet: ObsidionWallet,
  checkSpent?: CheckSpent,
): Promise<void> {
  const lane = pendingPaylinkLane(wallet, checkSpent)
  await lane.reconcile(await lane.chainSec())
}

export async function probeAccountResiduals(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  /** Nullifier read consulted before a reclaim notice; unset when the session cannot build one. */
  checkSpent?: CheckSpent,
): Promise<{
  current: OxideEnvTuple
  residuals: HistoricResidualSummary[]
  /** Non-terminal withdrawals, surfaced so the user knows they are untouched. */
  pendingWithdrawals: number
} | null> {
  const config = getConfig()
  const {
    transactions,
    pendingPaylinks,
    chainSec: readChainSec,
    reconcile,
  } = pendingPaylinkLane(wallet, checkSpent)
  const chainSec = await readChainSec()
  await reconcile(chainSec)

  const { current, historic } = await IntraRollupMigrationService.detectHistoricDeployments({
    ...config.oxideProfile,
    network: config.network,
  })
  if (historic.length === 0) {
    console.info("[migration] no historic deployments in manifest")
    return null
  }

  const publicClient = l1PublicClient(config)
  const msk = await getAuthService().getSecretKey()
  if (!msk) {
    console.info("[migration] wallet locked — probe skipped")
    return null
  }
  const stealthPublicKey = deriveStealthKey(msk).publicKey
  const recipient = account.getAddress()
  const depositMetadata = await (
    await account.makeDepositSpendMetadataResolver()
  )(recipient as never)
  const scanHead = await publicClient.getBlockNumber({ cacheTime: 0 })
  const broadcasterArtifact = await getSipaBroadcasterArtifact()
  const found = await probeHistoricResiduals({
    wallet,
    account,
    publicClient,
    current,
    historic,
    rows: await transactions.getTransactions(),
    nowSec: chainSec,
    sipaDiscovery: {
      scanRange: async (tuple) => ({
        fromBlock: await findDeployBlock(publicClient, tuple.portal, scanHead),
        toBlock: scanHead,
      }),
      sources: async (tuple) => {
        const { broadcaster } = await setupSipaDiscovery({
          pxe: wallet.pxe as never,
          node: wallet.node as never,
          publicClient,
          tuple,
          network: config.network,
          resolverFallbackTuple: current,
        })
        const contract = SIPABroadcasterContract.at(
          broadcaster,
          broadcasterArtifact,
          wallet as never,
        )
        const notes = await fetchSipaNotes(contract, recipient as never)
        return deriveRefundableSipaSources({
          notes: notes.map((note) => ({
            messageSecret: note.sharedSecretSalt.toString(),
            resweepable: note.resweepable,
          })),
          recipientL2Address: recipient.toString(),
          stealthPublicKey,
          tuple,
        })
      },
      balance: (tuple, sipaAddress) =>
        publicClient.readContract({
          address: tuple.token as Address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [sipaAddress as Address],
        }),
      claimed: (tuple, deposit) =>
        isSipaDepositClaimed(wallet.node as never, {
          l1Portal: tuple.portal as Address,
          l1ChainId: BigInt(config.l1ChainId),
          l2Token: AztecAddress.fromStringUnsafe(tuple.l2Token),
          rollupVersion: BigInt(tuple.rollupVersion),
          recipient,
          messageSecret: Fr.fromString(deposit.messageSecret),
          amount: deposit.amount,
          inboxIndex: deposit.messageLeafIndex,
          masterNullifierHidingKey: depositMetadata.masterNullifierHidingKey as never,
        }),
    },
  })
  await pendingPaylinks.recordPending(found.flatMap((r) => r.paylinkCandidates))
  await reconcile(chainSec)
  const withdrawals = WithdrawalStorage.get(webStorage)
  await withdrawals.load()
  return {
    current,
    residuals: found.filter((r) => r.hasResiduals),
    pendingWithdrawals: countPendingWithdrawals(withdrawals.list()),
  }
}
