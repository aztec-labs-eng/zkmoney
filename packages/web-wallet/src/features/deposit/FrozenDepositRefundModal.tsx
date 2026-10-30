import { useState } from "react"
import { formatUnits, isAddress, type Address, type Hex } from "viem"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { showReportableError } from "../../errors/errorModal"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { HashRow, l1TxUrl } from "../../ui/detailRows"
import { shortL1Addr } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { TextButton } from "../cutover/parts"
import { openMigrationDialog } from "../migration/migrationDialog"
import { isFlowCancelled, runOperation } from "../operations/operations"
import { ExitWalletRow } from "../withdraw/ExitWalletRow"
import { refundFrozenDeposit } from "./frozenDepositRefund"
import { isWalletRejection, useL1Wallet } from "./l1Wallet"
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
} from "./walletPrompt"

const STAGE: Record<L1ExitStage | "proving", string> = {
  "proving": "Making the refund proof…",
  "signing": "Approve in your wallet…",
  "awaiting-browser": "Approve in your browser…",
  "confirming": "Waiting for Ethereum…",
}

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
  const units = (amount: bigint) => `${formatUnits(amount, frozen.decimals)} ${frozen.symbol}`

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
        { operationId: crypto.randomUUID(), flow: "withdraw", summary: "Refund v5 deposit" },
        async () => {
          const channel = bridgeMode
            ? desktopBridgeChannel({
                destination: target,
                chainId: config.l1ChainId,
                publicClient: l1PublicClient(config),
                display: { title: "Refund your v5 deposit", lines: [["To", target]] },
                onStage,
              })
            : await injectedWalletChannel(config, { from: l1.account ?? undefined, onStage })
          return refundFrozenDeposit(frozen, target, channel, () => setStage("proving"))
        },
      )
      setDone(result)
    } catch (e) {
      if (e instanceof WalletPromptOpenError) {
        setRefused(e.message)
        return
      }
      if (prompt.cancelled(request) || isFlowCancelled(e) || isWalletRejection(e)) return
      showReportableError(e, "deposit:frozen-refund", { title: "Refund stopped" })
    } finally {
      prompt.settle(request)
      setStage(undefined)
    }
  }

  if (done)
    return (
      <Modal variant="create" label="Deposit refunded" onClose={onClose} className="ww-feedback">
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          Deposit refunded
        </GradientText>
        <div>
          <ConfirmationSheetDetailRow label="Amount" value={units(done.refunded)} />
          {done.hashes.map((hash) => (
            <HashRow key={hash} label="Transaction" hash={hash} url={l1TxUrl(hash)} />
          ))}
        </div>
        <PrimaryGradientButton title="Done" onClick={onClose} />
      </Modal>
    )

  return (
    <Modal
      variant="create"
      label="Refund a v5 deposit"
      onClose={stage ? undefined : onClose}
      className="ww-feedback"
    >
      <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
        Refund a v5 deposit
      </GradientText>
      <p className="ww-endpoints__intro">
        This deposit reached v5 after it closed. Refund it to an Ethereum address, or move it to v6.
      </p>
      <div className="ww-feedback__body">
        <TextField
          label="Send to"
          placeholder={bridgeMode ? "0x…" : "Your connected wallet, or paste an address"}
          value={typed}
          onChange={setTyped}
          error={typed && !typedValid ? "That isn't a valid Ethereum address" : undefined}
        />
        {target && !cleared && (
          <ScreeningNotice
            verdict={verdict}
            checkingCopy="Checking the address…"
            blockedFallback="This address can't receive funds from zk.money."
            errorCopy="Couldn't check the address."
            onRetry={rescreen}
          />
        )}
        <div>
          <ConfirmationSheetDetailRow label="Amount" value={units(frozen.amount)} />
          <ConfirmationSheetDetailRow
            label="Deposit address"
            value={shortL1Addr(record.sipaAddress)}
          />
          <ConfirmationSheetDetailRow label="To" value={target ? shortL1Addr(target) : "—"} />
          <ConfirmationSheetDetailRow label="Network" value={config.l1Chain.name} />
        </div>
        {!bridgeMode && <ExitWalletRow l1={l1} chainName={config.l1Chain.name} />}
        {stage && <p role="status">{STAGE[stage]}</p>}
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
        title="Refund"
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
        Move it to v6 instead
      </TextButton>
    </Modal>
  )
}
