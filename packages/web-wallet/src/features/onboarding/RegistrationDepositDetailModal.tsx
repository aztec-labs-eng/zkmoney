import { useEffect, useState } from "react"
import type { Address } from "viem"
import { useAztecContext, useScreener, type PendingRegistrationRecord } from "@obsidion/front-core"
import { readFundingTransfers, readSweepEvents } from "@obsidion/sdk"
import {
  ConfirmationSheetDetailRow,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import {
  AddressRow,
  CopyableValue,
  DetectingRow,
  HashRow,
  l1TxUrl,
  whenLabel,
} from "../../ui/detailRows"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import type { L1ExitStage } from "../deposit/sipaRecovery"
import { reusePasskeyAccount } from "./oxideOnboarding"
import { failureCode, fireEvent } from "../../lib/analytics"
import { canManualRegistrationSweep, manualRegistrationSweep } from "./registrationSweep"
import type { RegistrationTerms } from "./registrationTerms"
import { DepositAddressBlock } from "./steps/DepositAddressBlock"

/** Where the registration stands once a deposit is at the address, in the feed's words. */
export function registrationDepositStatus(record: PendingRegistrationRecord): {
  label: string
  badge: StatusBadgeStyle
} {
  if (record.phase === "confirmed")
    return { label: "Registered, funds on the way", badge: "pending" }
  if (record.sweptAt !== undefined) return { label: "Confirming on-chain", badge: "pending" }
  if (record.phase === "funded" || record.fundedAt !== undefined) {
    return { label: `Registering @${record.tag}`, badge: "pending" }
  }
  return { label: "Deposit received, waiting for the sweep", badge: "pending" }
}

export interface RegistrationFunding {
  from: Address
  txHash: string
  /** Total funded across every transfer in, base units. `from`/`txHash` pin the first (the funder). */
  amount: bigint
}

/**
 * Who funded the SIPA, with which tx and how much, read from the token's Transfer logs: the record
 * only stamps the hash, and only once a tick has seen the deposit. `amount` sums every transfer in
 * so a topped-up deposit reports its full gross, matching the registration machine's own funding
 * sum; `from`/`txHash` name the first (originating) transfer. Undefined while the read is out.
 */
export function useFundingTransfer(record: PendingRegistrationRecord | null) {
  const [funding, setFunding] = useState<RegistrationFunding>()
  const token = record?.depositToken
  const sipa = record?.sipaAddress
  useEffect(() => {
    if (!token || !sipa) return
    let live = true
    readFundingTransfers(l1PublicClient(getConfig()), token as Address, sipa as Address)
      .then((transfers) => {
        const first = transfers[0]
        if (live && first) {
          const total = transfers.reduce((sum, t) => sum + t.amount, 0n)
          setFunding({ from: first.from, txHash: first.txHash, amount: total })
        }
      })
      .catch((err) => console.warn("funding transfer read failed", err))
    return () => {
      live = false
    }
  }, [token, sipa])
  return funding
}

/** The sweep that emptied the SIPA, read from its own Sweep log when the record never stamped it. */
function useSweepTx(record: PendingRegistrationRecord) {
  const [txHash, setTxHash] = useState<string>()
  const sipa = record.sipaAddress
  const known = record.sweepTxHash
  useEffect(() => {
    if (known) return
    let live = true
    readSweepEvents(l1PublicClient(getConfig()) as never, sipa as never)
      .then((sweeps) => {
        const first = sweeps[0]
        if (live && first) setTxHash(first.txHash)
      })
      .catch((err) => console.warn("sweep read failed", err))
    return () => {
      live = false
    }
  }, [sipa, known])
  return known ?? txHash
}

/**
 * Registration-deposit detail, the registration counterpart of DepositDetailModal: the amount and
 * where the registration stands, over the same facts a deposit shows (funder, funding and sweep
 * transactions with explorer links, the address) plus the terms the claim carried. While the
 * address still needs funds, the pay QR and copyable address render right here.
 */
export function RegistrationDepositDetailModal({
  record,
  terms,
  funding,
  amount,
  deposited,
  feeLabel,
  skimLabel,
  pay,
  onClose,
}: {
  record: PendingRegistrationRecord
  terms: RegistrationTerms | null
  funding?: RegistrationFunding
  /** Headline figure, as the feed row shows it: the credit the sweep produces. */
  amount: string
  /** What the sender actually put at the address (gross), when known. */
  deposited?: string
  /** The fee the deposit covers, or "Waived". */
  feeLabel: string
  /** The bridge's sweep skim, once the deposit covers the total. */
  skimLabel?: string
  /** Set while the address still needs funds: renders the pay QR + address inline. */
  pay?: { token: Address; chainId: number; total: bigint; tokenSymbol: string }
  onClose: () => void
}) {
  const status = registrationDepositStatus(record)
  const fundingTxHash = record.fundingTxHash ?? funding?.txHash
  const sweepTxHash = useSweepTx(record)
  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
            Registration deposit
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>{amount}</div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            <StatusBadge label={status.label} badgeStyle={status.badge} />
          </div>
        </div>
        <ConfirmationSheetDetailRow label="Name" value={`${record.tag}.zk.money`} />
        <ConfirmationSheetDetailRow label="Started" value={whenLabel(record.startTime)} />
        {record.fundedAt !== undefined && (
          <ConfirmationSheetDetailRow label="Deposit seen" value={whenLabel(record.fundedAt)} />
        )}
        {record.sweptAt !== undefined && (
          <ConfirmationSheetDetailRow label="Swept" value={whenLabel(record.sweptAt)} />
        )}
        <ConfirmationSheetDetailRow
          label="Deposited"
          value={deposited ?? amount.replace(/^\+/, "")}
        />
        <ConfirmationSheetDetailRow label="Registration fee" value={feeLabel} />
        {skimLabel && <ConfirmationSheetDetailRow label="Deposit fee" value={skimLabel} />}
        {terms && terms.deadline > 0 && (
          <ConfirmationSheetDetailRow
            label="Reserved until"
            value={whenLabel(terms.deadline * 1000)}
          />
        )}
        <ConfirmationSheetDetailRow
          label="Deposit address"
          value={<CopyableValue text={record.sipaAddress} />}
        />
        {/* Where the funds came from identifies the deposit, so both rows hold their place
            until the Transfer log read lands. */}
        {funding ? (
          <AddressRow label="Funder" address={funding.from} />
        ) : (
          <DetectingRow label="Funder" />
        )}
        {fundingTxHash ? (
          <HashRow label="Funding transaction" hash={fundingTxHash} url={l1TxUrl(fundingTxHash)} />
        ) : (
          <DetectingRow label="Funding transaction" />
        )}
        {sweepTxHash && (
          <HashRow label="Sweep transaction" hash={sweepTxHash} url={l1TxUrl(sweepTxHash)} />
        )}
        {pay && (
          <div style={{ marginTop: 16 }}>
            <DepositAddressBlock
              address={record.sipaAddress as Address}
              token={pay.token}
              chainId={pay.chainId}
              total={pay.total}
              tokenSymbol={pay.tokenSymbol}
              qrSize={130}
            />
          </div>
        )}
        <p className="zkm-type-body-sm" style={{ color: "var(--text-secondary)", marginTop: 12 }}>
          The sweep registers the name and bridges what is left after the fee into this wallet.
        </p>
        {canManualRegistrationSweep(record) && <ManualSweepAction record={record} />}
      </div>
    </div>
  )
}

const SWEEP_STAGE_LABELS: Record<L1ExitStage, string> = {
  "signing": "Waiting for your wallet…",
  "awaiting-browser": "Finish in your browser…",
  "confirming": "Confirming…",
}

/**
 * The small escape hatch: submit the registration sweep yourself instead of waiting for a relayer.
 * One passkey assertion recovers the keys; manual skips the relayer, never the fee.
 */
function ManualSweepAction({ record }: { record: PendingRegistrationRecord }) {
  const { obsidionWallet } = useAztecContext()
  const screener = useScreener()
  const [stage, setStage] = useState<"idle" | "destination" | "passkey" | L1ExitStage>("idle")
  const [destination, setDestination] = useState("")
  const [error, setError] = useState<string>()
  const busy = stage !== "idle" && stage !== "destination"

  const run = async () => {
    setError(undefined)
    if (isDesktopL1SubmitActive() && stage !== "destination") {
      setStage("destination")
      return
    }
    if (!obsidionWallet) {
      setError("The wallet is still starting. Try again in a moment.")
      return
    }
    try {
      setStage("passkey")
      const keys = await reusePasskeyAccount(obsidionWallet, record.l2Address)
      const opts = isDesktopL1SubmitActive() ? { destination: destination as Address } : {}
      // The paid address (typed destination or the connected account) is only known once the
      // channel resolves, so it is screened at submit rather than in the form.
      await manualRegistrationSweep(record, {
        keys,
        ...opts,
        screen: (a) => screener.screen(a),
        onStage: setStage,
      })
      setStage("idle")
    } catch (err) {
      setStage("idle")
      fireEvent("action_failed", { action: "registration_deposit", code: failureCode(err) })
      setError(err instanceof Error ? err.message.split("\n")[0] : "The sweep didn't go through.")
    }
  }

  return (
    <div style={{ marginTop: 10, textAlign: "center" }}>
      {stage === "destination" && (
        <input
          className="ww-manual-sweep__destination"
          placeholder="Ethereum address for the network tip"
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
        />
      )}
      <button
        type="button"
        className="zkm-btn-reset ww-deposit-actions__link"
        onClick={() => void run()}
        disabled={busy || (stage === "destination" && !destination)}
      >
        {busy
          ? stage === "passkey"
            ? "Confirm your passkey…"
            : SWEEP_STAGE_LABELS[stage as L1ExitStage]
          : "Sweep manually"}
      </button>
      {error && (
        <p
          className="zkm-type-body-sm"
          style={{ color: "var(--accent-red, #e5484d)", marginTop: 6 }}
        >
          {error}
        </p>
      )}
    </div>
  )
}
