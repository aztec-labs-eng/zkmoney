import { WalletError } from "@obsidion/core/errors"
import { useState } from "react"
import { formatUnits, isAddress, type Address } from "viem"
import { ConfirmationSheetDetailRow, TextField } from "@obsidion/web-ds"
import { l1PublicClient } from "../../../config/oxideTuple"
import { useAnalytics } from "../../../lib/analytics"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { tokenFigure } from "../../parts/format"
import { AddressLink } from "../../parts/AddressLink/AddressLink"
import { useL1Links } from "../../parts/detailRows"
import { ScreeningNotice, useScreenedAddress } from "../../parts/screening"
import { TextButton } from "../../cutover/parts"
import { openMigrationDialog } from "@obsidion/wallet-features/flows/migration/useMigrationDialog"
import { runOperation } from "@obsidion/wallet-features/operations/operations"
import { flowCancelled } from "@obsidion/wallet-features/operations/flowCancelled"
import { ManualExitSheet } from "../../withdraw/ManualExitSheet"
import { useL1Wallet } from "../../../session/useL1Wallet"
import { useSession } from "../../../session/session"
import copy from "@obsidion/wallet-features/deposit/recovery/FrozenDepositRefundModal.copy"
import { refundFrozenDeposit } from "@obsidion/wallet-features/flows/deposit/frozenDepositRefund"
import type { StrandedFrozenDeposit } from "@obsidion/wallet-features/flows/deposit/strandedToken"
import { desktopBridgeChannel, injectedWalletChannel } from "../../../session/l1ExitChannels"

/** Refunds a previous version's deposit stuck in its frozen portal, or hands it to the upgrade. */
export function FrozenDepositRefundModal({
  found: { record, frozen },
  onClose,
}: {
  found: StrandedFrozenDeposit
  onClose: () => void
}) {
  const analytics = useAnalytics()
  const session = useSession()
  const { config, pace } = session.page
  const { l1AddressUrl } = useL1Links()
  const bridgeMode = isDesktopL1SubmitActive()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const [typed, setTyped] = useState("")
  const [paid, setPaid] = useState<{ amount: bigint; to: Address }>()
  const typedValid = isAddress(typed.trim())
  // Empty pays the connected wallet. The desktop helper picks its payer later, so it needs one typed.
  const target = typedValid
    ? (typed.trim() as Address)
    : typed || bridgeMode || l1.wrongChain
    ? null
    : l1.account
  const { verdict, cleared, rescreen } = useScreenedAddress(target)
  const units = (amount: bigint) =>
    fmt(copy.units, { amount: formatUnits(amount, frozen.decimals), symbol: frozen.symbol })

  return (
    <ManualExitSheet
      label={copy.title}
      title={copy.title}
      doneTitle={copy.doneTitle}
      explainer={copy.intro}
      facts={
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <TextField
            label={copy.sendTo}
            placeholder={bridgeMode ? copy.placeholderBridge : copy.placeholder}
            value={typed}
            onChange={setTyped}
            error={typed && !typedValid ? copy.invalidAddress : undefined}
          />
          {target && !cleared && (
            <ScreeningNotice
              flow="deposit-exit"
              verdict={verdict}
              checkingCopy={copy.screening.checking}
              blockedFallback={copy.screening.blocked}
              errorCopy={copy.screening.error}
              onRetry={rescreen}
            />
          )}
          <div>
            <ConfirmationSheetDetailRow label={copy.amount} value={units(frozen.amount)} />
            <ConfirmationSheetDetailRow
              label={copy.depositAddress}
              value={
                <AddressLink address={record.sipaAddress} url={l1AddressUrl(record.sipaAddress)} />
              }
            />
            <ConfirmationSheetDetailRow
              label={copy.to}
              value={target ? <AddressLink address={target} url={l1AddressUrl(target)} /> : "--"}
            />
            <ConfirmationSheetDetailRow label={copy.network} value={config.l1Chain.name} />
          </div>
        </div>
      }
      buttonTitle={copy.refund}
      blocked={!target || !cleared}
      preparing={copy.proving}
      secondary={
        <TextButton
          onClick={() => {
            onClose()
            openMigrationDialog()
          }}
        >
          {copy.moveInstead}
        </TextButton>
      }
      run={({ wagmi, from, onHelperOpened, onStage, nextRequest }) =>
        runOperation(
          session,
          flowCancelled(session.page.platform),
          {
            operationId: crypto.randomUUID(),
            flow: "deposit-refund",
            summary: fmt(copy.operationSummary, {
              amount: tokenFigure(formatUnits(frozen.amount, frozen.decimals), frozen.symbol),
            }),
          },
          async () => {
            const to = target as Address
            const channel = bridgeMode
              ? desktopBridgeChannel({
                  destination: to,
                  chainId: config.l1ChainId,
                  publicClient: l1PublicClient(config),
                  display: { title: copy.helperTitle, lines: [[copy.to, to]] },
                  onHelperOpened,
                  onStage,
                  pace,
                  clock: session.page,
                })
              : await injectedWalletChannel(config, { wagmi, from, onStage, pace })
            const result = await refundFrozenDeposit(session, frozen, to, channel, nextRequest)
            setPaid({ amount: result.refunded, to })
            return result.hashes
          },
        )
      }
      refusal={(e) =>
        e instanceof WalletError && e.code === "migration.sourceBusy" ? copy.upgradeBusy : undefined
      }
      onError={(e) => {
        if (flowCancelled(session.page.platform)(e)) return
        actionFailed(analytics.fireEvent, "deposit:recover", e)
        session.page.platform.errors.report(e, "deposit:frozen-refund", { title: copy.stopped })
      }}
      done={
        paid &&
        fmtNodes(copy.done, {
          amount: units(paid.amount),
          to: <AddressLink address={paid.to} url={l1AddressUrl(paid.to)} />,
        })
      }
      onClose={onClose}
    />
  )
}
