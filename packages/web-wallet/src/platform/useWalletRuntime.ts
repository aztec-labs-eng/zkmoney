import { useEffect } from "react"
import {
  balanceScope,
  BalanceStorage,
  bootPriority,
  ContactStorage,
  createCatchUp,
  createSavingsLookup,
  createTagForwardResolver,
  createTransferEventSource,
  createTransferScan,
  createWalletSyncSource,
  getActiveNetworkId,
  oldVersionWithdrawalTask,
  previousAccountScanTask,
  startRuntime,
  TransferEventScanner,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  WalletSyncCoordinator,
  within,
  type ReadonlyStore,
  type TransferScanContext,
} from "@obsidion/front-core"
import { TokenActionEnum } from "@obsidion/core/constants"
import { getConfig } from "../config/env"
import { getPreviousAccountWatcher } from "../features/backupPasskey/previousAccountWatcher"
import { broadcastState } from "../features/broadcasts/broadcastState"
import { resolveTagForCommit } from "../features/contacts/registryResolution"
import { loadWalletIdentity } from "../features/identity/walletIdentity"
import { markPreviousAccountFiled } from "../features/paylink/paylinkRescanState"
import {
  importHistoricActivityOnce,
  importHistoricContactsOnce,
} from "../features/migration/historicActivityImport"
import { savingsRescanToken } from "../features/savings/savingsGateway"
import { settleOldVersionWithdrawal } from "../features/withdraw/oldVersionWithdrawals"
import { rescanWithdrawals } from "../features/withdraw/withdrawGateway"
import { mergedRows, oldVersionWithdrawalRecords } from "../ui/activity/feedSources"
import { useSession } from "./session"
import { webStorage } from "./storage/WebStorageAdapter"
import { createContactsByL2 } from "./xmtp/adapters"

const documentVisible: ReadonlyStore<boolean> = {
  get: () => document.visibilityState === "visible",
  subscribe(listener) {
    document.addEventListener("visibilitychange", listener)
    return () => document.removeEventListener("visibilitychange", listener)
  },
}

/**
 * Runs the wallet's background tasks while the account is unlocked over a ready PXE: the transfer
 * scans of the account and of a rotated wallet's previous account, the rescan of Main's withdrawals
 * (Savings' are rebuilt with its moves), the Savings lookup, old-version withdrawals' refund checks
 * and the one-shot import of the activity this browser kept for the account on retired rollups.
 * They stop on lock or teardown.
 */
export function useWalletRuntime(enabled: boolean): void {
  const { tokenService } = useAssetContext()
  const { obsidionWallet, currentNetwork } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { contractService } = useContractServiceContext()
  const { activity, reads, withdrawals, db } = useSession()

  useEffect(() => {
    const identity = loadWalletIdentity()
    const networkId = getActiveNetworkId()
    if (!enabled || !tokenService || !obsidionWallet || !obsidionAccount) return
    if (!identity || !networkId || !currentNetwork) return

    const context: TransferScanContext = {
      accountAddress: identity.address,
      // Nameless accounts still receive; the tag is display-only, so fall back to the address.
      accountTag: identity.handle ?? identity.address,
      networkId,
      endpointScope: getConfig().nodeEndpointDigest,
    }
    const scan = createTransferScan({
      context,
      token: () => tokenService.fetchTokenInformation(),
      visible: documentVisible,
      // The balance of the account the page runs on.
      main: {
        readBalanceAssumingSynced: () => tokenService.readBalanceAssumingSynced(obsidionAccount),
      },
      coordinator: (token, readBalances) =>
        new WalletSyncCoordinator({
          source: createWalletSyncSource({
            readBalances,
            prepareToken: async () => {
              await tokenService.getTokenContract()
            },
            wallet: obsidionWallet,
            tokenAddress: token.address,
            accountAddress: identity.address,
            contractService: contractService ?? undefined,
          }),
          db,
          transactionStore: activity,
          // A fresh manifest: the contact cache never vouches for a sender.
          tags: createTagForwardResolver(resolveTagForCommit),
          contacts: createContactsByL2(ContactStorage.get()),
          token,
          balance: {
            store: BalanceStorage.get(webStorage),
            scope: balanceScope(
              currentNetwork.type,
              obsidionAccount.getCompleteAddress().toString(),
            ),
            tokenAddress: token.address,
          },
          // A pending row settles wherever it sits, even past the newest rows.
          transactions: mergedRows([activity.view, reads.pending]),
          withdrawals: withdrawals.list,
        }),
    })
    const runtime = startRuntime(
      [
        scan.task,
        previousAccountScanTask({
          previousAccount: () => getPreviousAccountWatcher().registeredAddress(),
          context,
          scanner: async (previous) => {
            const token = await tokenService.fetchTokenInformation()
            return new TransferEventScanner({
              source: createTransferEventSource({
                wallet: obsidionWallet,
                tokenAddress: token.address,
                accountAddress: previous,
                contractService: contractService ?? undefined,
              }),
              db,
              transactionStore: activity,
              tags: createTagForwardResolver(resolveTagForCommit),
              contacts: createContactsByL2(ContactStorage.get()),
              token,
              // Its rows land live: the account's own scan holds the activity skeleton.
              catchUp: createCatchUp(),
              // It may be a payout one of the account's links waits on, or money Home's line
              // should offer to move at once, watch or none.
              onFiled: (rows) => {
                markPreviousAccountFiled()
                if (rows.some((row) => row.action === TokenActionEnum.RECEIVE))
                  void getPreviousAccountWatcher().checkNow()
              },
            })
          },
        }),
        {
          id: "historicActivity",
          stage: "historicActivity",
          cadence: "once", // a failed import is retried next boot
          run: async () => void (await importHistoricActivityOnce()),
        },
        {
          id: "historicContacts",
          cadence: "once", // a failed import is retried next boot
          run: async () => void (await importHistoricContactsOnce()),
        },
        {
          id: "withdrawalRescan",
          stage: "withdrawalRescan",
          cadence: "once", // not retried: the Savings replay runs it again
          run: async ({ signal }) => {
            const rescan = rescanWithdrawals(obsidionWallet, [{ tokenService }])
            await within(rescan, "withdrawalRescan", { signal })
          },
        },
        createSavingsLookup({
          lookup: async () =>
            (await savingsRescanToken(obsidionWallet, obsidionAccount))?.tokenService,
          scan,
          refreshBalance: () => WalletSyncCoordinator.refreshBalance(),
        }),
        oldVersionWithdrawalTask({
          records: oldVersionWithdrawalRecords(),
          settle: (id) =>
            settleOldVersionWithdrawal(id, (hash) => broadcastState(obsidionWallet, hash)),
        }),
      ],
      {
        db,
        whenReady: (stage) => bootPriority.whenReady(stage),
        visible: documentVisible,
      },
    )
    return () => {
      runtime.stop()
      scan.dispose()
    }
  }, [
    enabled,
    tokenService,
    obsidionWallet,
    obsidionAccount,
    currentNetwork,
    contractService,
    activity,
    reads,
    withdrawals,
    db,
  ])
}
