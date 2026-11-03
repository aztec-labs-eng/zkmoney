import { useState } from "react"
import { formatUnits, isAddress, type Address, type Hex } from "viem"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { getConfig } from "../../../config/env"
import { l1PublicClient } from "../../../config/oxideTuple"
import { showReportableError } from "../../../errors/errorModal"
import { fmt } from "../../../lib/fmt"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { HashRow, l1TxUrl } from "../../../ui/detailRows"
import { shortL1Addr } from "../../../ui/format"
import { Modal } from "../../../ui/Modal"
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import { TextButton } from "../../cutover/parts"
import { SourceBusyError } from "../../migration/createWebMetadataMigration"
import { openMigrationDialog } from "../../migration/migrationDialog"
import { isFlowCancelled, runOperation } from "../../operations/operations"
import { ExitWalletRow } from "../../withdraw/ExitWalletRow"
import copy from "./FrozenDepositRefundModal.copy"
import { refundFrozenDeposit } from "./frozenDepositRefund"
import { isWalletRejection, useL1Wallet } from "../l1Wallet"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitStage,
  type StrandedFrozenDeposit,
} from "./sipaRecovery"
import {
  useWalletPrompt,
  useWalletPromptStall,
  WalletPromptNote,
  WalletPromptOpenError,
  type WalletPromptToken,
} from "../walletPrompt"

/** Refunds a previous version's deposit stuck in its frozen portal, or hands it to the upgrade. */
export function FrozenDepositRefundModal({
  found: { record, frozen },
  onClose,
}: {
  found: StrandedFrozenDeposit
  onClose: () => void
}) {
  const config = getConfig()
  const bridgeMode = isDesktopL1SubmitActive()
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  const [typed, setTyped] = useState("")
  const [stage, setStage] = useState<L1ExitStage | "proving">()
  const [refused, setRefused] = useState<string>()
  const [done, setDone] = useState<{ refunded: bigint; hashes: Hex[] }>()
  const prompt = useWalletPrompt()
  const stalled = useWalletPromptStall(stage === "signing")
  const typedValid = isAddress(typed.trim())
  // Empty pays the connected wallet. The desktop helper picks its payer later, so it needs one typed.
  const target = typedValid
    ? (typed.trim() as Address)
    : typed || bridgeMode || l1.wrongChain
    ? null
    : l1.account
  const { verdict, cleared, rescreen } = useScreenedAddress(target, "deposit-exit")
  const ready = bridgeMode || (!!l1.account && !l1.wrongChain)
  const units = (amount: bigint) =>
    fmt(copy.units, { amount: formatUnits(amount, frozen.decimals), symbol: frozen.symbol })

  const refund = async () => {
    if (!target) return
    if (prompt.openElsewhere) {
      setRefused(prompt.openElsewhere)
      return
    }
    setRefused(undefined)
    setStage("proving")
    let request: WalletPromptToken | undefined
    // Confirming means the wallet answered; the slot frees before the receipt lands.
    const onStage = (next: L1ExitStage) => {
      setStage(next)
      if (next === "confirming") prompt.settle(request)
    }
    try {
      request = prompt.begin()
      const result = await runOperation(
        { operationId: crypto.randomUUID(), flow: "withdraw", summary: copy.operationSummary },
        async () => {
          const channel = bridgeMode
            ? desktopBridgeChannel({
                destination: target,
                chainId: config.l1ChainId,
                publicClient: l1PublicClient(config),
                display: { title: copy.helperTitle, lines: [[copy.to, target]] },
                onStage,
              })
            : await injectedWalletChannel(config, { from: l1.account ?? undefined, onStage })
          return refundFrozenDeposit(frozen, target, channel, () => {
            setStage("proving")
            // The next batch's transaction is a new wallet request.
            request = prompt.begin()
          })
        },
      )
      setDone(result)
    } catch (e) {
      if (e instanceof WalletPromptOpenError) {
        setRefused(e.message)
        return
      }
      if (e instanceof SourceBusyError) {
        setRefused(copy.upgradeBusy)
        return
      }
      if (prompt.cancelled(request) || isFlowCancelled(e) || isWalletRejection(e)) return
      showReportableError(e, "deposit:frozen-refund", { title: copy.stopped })
    } finally {
      prompt.settle(request)
      setStage(undefined)
    }
  }

  if (done)
    return (
      <Modal variant="create" label={copy.doneTitle} onClose={onClose} className="ww-feedback">
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          {copy.doneTitle}
        </GradientText>
        <div>
          <ConfirmationSheetDetailRow label={copy.amount} value={units(done.refunded)} />
          {done.hashes.map((hash) => (
            <HashRow key={hash} label={copy.transaction} hash={hash} url={l1TxUrl(hash)} />
          ))}
        </div>
        <PrimaryGradientButton title={copy.done} onClick={onClose} />
      </Modal>
    )

  return (
    <Modal
      variant="create"
      label={copy.title}
      onClose={stage ? undefined : onClose}
      className="ww-feedback"
    >
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        {copy.title}
      </GradientText>
      <p className="ww-endpoints__intro">{copy.intro}</p>
      <div className="ww-feedback__body">
        <TextField
          label={copy.sendTo}
          placeholder={bridgeMode ? copy.placeholderBridge : copy.placeholder}
          value={typed}
          onChange={setTyped}
          error={typed && !typedValid ? copy.invalidAddress : undefined}
        />
        {target && !cleared && (
          <ScreeningNotice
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
            value={shortL1Addr(record.sipaAddress)}
          />
          <ConfirmationSheetDetailRow label={copy.to} value={target ? shortL1Addr(target) : "—"} />
          <ConfirmationSheetDetailRow label={copy.network} value={config.l1Chain.name} />
        </div>
        {!bridgeMode && <ExitWalletRow l1={l1} chainName={config.l1Chain.name} />}
        {stage && <p role="status">{copy.stage[stage]}</p>}
        {stalled && (
          <WalletPromptNote
            walletName={l1.walletName}
            onCancel={() => {
              prompt.cancel()
              setStage(undefined)
            }}
          />
        )}
        {refused && (
          <p className="ww-feedback__error" role="alert" data-testid="frozen-refund-refused">
            {refused}
          </p>
        )}
      </div>
      <PrimaryGradientButton
        title={copy.refund}
        isLoading={!!stage}
        isDisabled={!ready || !target || !cleared || !!stage}
        onClick={() => void refund()}
      />
      <TextButton
        disabled={!!stage}
        onClick={() => {
          onClose()
          openMigrationDialog()
        }}
      >
        {copy.moveInstead}
      </TextButton>
    </Modal>
  )
}
