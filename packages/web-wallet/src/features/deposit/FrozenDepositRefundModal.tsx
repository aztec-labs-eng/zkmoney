import { useState } from "react"
import { formatUnits, isAddress, type Address, type Hex } from "viem"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import { getConfig, l1ChainFor } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { HashRow, l1TxUrl } from "../../ui/detailRows"
import { shortL1Addr } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { TextButton } from "../cutover/parts"
import { openMigrationDialog } from "../migration/migrationDialog"
import { refundFrozenDeposit } from "./frozenDepositRefund"
import { isWalletRejection, useL1Wallet } from "./l1Wallet"
import {
  desktopBridgeChannel,
  injectedWalletChannel,
  type L1ExitStage,
  type StrandedFrozenDeposit,
} from "./sipaRecovery"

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
  const [error, setError] = useState<string>()
  const [hashes, setHashes] = useState<Hex[]>()
  const typedValid = isAddress(typed.trim())
  // Empty pays the connected wallet. The desktop helper picks its payer later, so it needs one typed.
  const target = typedValid
    ? (typed.trim() as Address)
    : typed || bridgeMode || l1.wrongChain
    ? null
    : l1.account
  const { verdict, cleared, rescreen } = useScreenedAddress(target, "deposit-exit")
  const needsWallet = !bridgeMode && (!l1.account || l1.wrongChain)
  const amount = `${formatUnits(frozen.amount, frozen.decimals)} ${frozen.symbol}`

  const refund = async () => {
    if (!target) return
    setError(undefined)
    setStage("proving")
    try {
      const channel = bridgeMode
        ? desktopBridgeChannel({
            destination: target,
            chainId: config.l1ChainId,
            publicClient: l1PublicClient(config),
            display: { title: "Refund your v5 deposit", lines: [["To", target]] },
            onStage: setStage,
          })
        : await injectedWalletChannel(config, { from: l1.account ?? undefined, onStage: setStage })
      setHashes(await refundFrozenDeposit(frozen, target, channel))
    } catch (e) {
      if (!isWalletRejection(e)) setError(e instanceof Error ? e.message : String(e))
    } finally {
      setStage(undefined)
    }
  }

  if (hashes)
    return (
      <Modal variant="create" label="Deposit refunded" onClose={onClose} className="ww-feedback">
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          Deposit refunded
        </GradientText>
        <div>
          <ConfirmationSheetDetailRow label="Amount" value={amount} />
          {hashes.map((hash) => (
            <HashRow key={hash} label="Transaction" hash={hash} url={l1TxUrl(hash)} />
          ))}
        </div>
        <PrimaryGradientButton title="Done" onClick={onClose} />
      </Modal>
    )

  return (
    <Modal variant="create" label="Refund a v5 deposit" onClose={onClose} className="ww-feedback">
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
          <ConfirmationSheetDetailRow label="Amount" value={amount} />
          <ConfirmationSheetDetailRow
            label="Deposit address"
            value={shortL1Addr(record.sipaAddress)}
          />
          <ConfirmationSheetDetailRow label="To" value={target ? shortL1Addr(target) : "—"} />
          <ConfirmationSheetDetailRow label="Network" value={l1ChainFor(config.l1ChainId).name} />
        </div>
        {stage && <p role="status">{STAGE[stage]}</p>}
        {error && (
          <p className="ww-feedback__error" role="alert" data-testid="frozen-refund-error">
            {error}
          </p>
        )}
      </div>
      {needsWallet ? (
        <PrimaryGradientButton
          title={l1.wrongChain ? `Switch to ${config.l1Chain.name}` : "Connect wallet to pay gas"}
          isLoading={l1.connecting}
          onClick={l1.wrongChain ? l1.switchNetwork : l1.connect}
        />
      ) : (
        <PrimaryGradientButton
          title="Refund"
          isLoading={!!stage}
          isDisabled={!target || !cleared || !!stage}
          onClick={() => void refund()}
        />
      )}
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
