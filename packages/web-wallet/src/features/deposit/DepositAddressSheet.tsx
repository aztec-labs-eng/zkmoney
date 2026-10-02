import type { ReactNode } from "react"
import { Icon, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { BroadcastStatusRow } from "../broadcasts/BroadcastStatusRow"
import { tokenAmountLabel } from "./AddressLimits"
import {
  AddressCard,
  LimitsDrawer,
  SheetHead,
  WaitingBlock,
  type DepositSpottedProblem,
} from "./addressSheetParts"
import type { DepositTokenOption } from "./loadDepositFacts"

/** Creating: no address to show yet. Waiting: copied, watching the address. Spotted: funds seen. */
export type DepositSheetPhase = "creating" | "ready" | "waiting" | "spotted"

/**
 * The address for one coin, from its creation to the funds being spotted. The screen owns the
 * address, the balance reads and the phase; the sheet only shows them and asks for copies and reads.
 */
export function DepositAddressSheet({
  token,
  chainName,
  phase,
  publishing = false,
  creatingNote,
  address,
  paymentUri,
  canCopy,
  copied,
  onCopy,
  balance,
  lastReadAt,
  checking,
  onCheck,
  funded,
  arriving,
  limitNow,
  limits,
  arrivalMinutes,
  onPayWithWallet,
  walletLabel = "Pay with wallet",
  readError = false,
  problem,
  limitLabel,
  onOpenActivity,
  onClose,
}: {
  token: DepositTokenOption
  chainName: string
  phase: DepositSheetPhase
  /** The address's broadcast has not landed; the ledger is publishing it. */
  publishing?: boolean
  /** Why the address is not here yet, when it is not just slow. */
  creatingNote?: string
  address?: string
  /** The EIP-681 transfer URI the QR encodes; absent while nothing may be scanned. */
  paymentUri?: string
  canCopy: boolean
  copied: boolean
  onCopy: () => void
  /** The last balance read at the address. */
  balance: bigint
  lastReadAt?: number
  /** A balance read is out. */
  checking: boolean
  onCheck: () => void
  funded?: bigint
  /** What the spotted amount credits after the fee, as a `$` figure. */
  arriving?: string
  /** The `$` figure that fits right now, on the limits row. */
  limitNow: string
  /** The limits drawer's rows. */
  limits: ReactNode
  /** Minutes from spotted to credited; unknown until the chain's timing is read. */
  arrivalMinutes?: number
  /** The connected-wallet path: the sheet closes and the funding flow takes over. */
  onPayWithWallet?: () => void
  walletLabel?: string
  /** The last balance read failed. */
  readError?: boolean
  problem?: DepositSpottedProblem
  /** The per-transaction limit as a `$` figure, named when the spotted amount is over it. */
  limitLabel?: string
  onOpenActivity?: () => void
  onClose: () => void
}) {
  const { symbol, decimals } = token
  const copiedNow = copied && phase === "ready"
  const arrivalPhrase = arrivalMinutes === undefined ? "a few minutes" : `${arrivalMinutes} minutes`
  const fundedLabel = tokenAmountLabel(funded ?? 0n, decimals, symbol)

  const title =
    phase === "creating"
      ? "Creating your address..."
      : phase === "ready"
      ? `Send ${symbol} to this address`
      : phase === "waiting"
      ? `Waiting for your ${symbol}`
      : `${fundedLabel} spotted`
  const subtitle =
    phase === "creating"
      ? creatingNote ?? "Just a moment. You'll copy it into your exchange or wallet next."
      : phase === "ready"
      ? `Copy it into your exchange or wallet and send ${symbol} on Ethereum. Then wait, we'll tell you when it lands.`
      : phase === "waiting"
      ? `Send ${symbol} on Ethereum to the address below. It shows up here as soon as the network sees it.`
      : problem === "limit"
      ? `This deposit is over the ${
          limitLabel ?? "deposit"
        } limit, so it can't be credited as is. Recover it to an Ethereum address from Activity.`
      : problem === "capacity"
      ? `This deposit is over what the network can take right now. It's credited once capacity frees up, which can take longer than ${arrivalPhrase}.`
      : `Your funds are on their way to your private balance and should arrive in about ${arrivalPhrase}.`

  return (
    <Modal
      variant="bare"
      label="Deposit address"
      className="ww-deposit-warning ww-deposit-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <SheetHead
        token={token}
        busy={phase === "waiting" || phase === "creating" || publishing}
        icon={
          phase === "spotted" ? (
            <Icon name="check" size={44} color="var(--accent-green)" strokeWidth={2.5} />
          ) : undefined
        }
        title={title}
        subtitle={subtitle}
        smallSubtitle={phase === "waiting" || phase === "spotted"}
      />

      {phase === "spotted" ? (
        <>
          <WaitingBlock
            state="spotted"
            sent={fundedLabel}
            arriving={arriving}
            arrivalMinutes={arrivalMinutes}
            problem={problem}
          />
          <p className="ww-deposit-sheet__note">
            {problem === "limit"
              ? "Recovery sends the whole amount to an Ethereum address you choose. The deposit shows in Activity with a Recover button."
              : "You can close this screen. We'll notify you when the deposit arrives."}
          </p>
          <button
            type="button"
            className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost"
            onClick={problem === "limit" && onOpenActivity ? onOpenActivity : onClose}
          >
            {problem === "limit" && onOpenActivity ? "Open Activity" : "Close"}
          </button>
        </>
      ) : (
        <>
          <AddressCard
            address={address}
            qrUri={paymentUri}
            icon={token.icon}
            networkName={chainName}
            canCopy={canCopy}
            onCopy={onCopy}
            copied={copied}
            pulse={phase === "waiting"}
          >
            {publishing && address && <BroadcastStatusRow address={address} />}
            {phase === "waiting" && (
              <WaitingBlock
                state="waiting"
                balance={tokenAmountLabel(balance, decimals, symbol)}
                lastReadAt={lastReadAt}
                readError={readError}
                checking={checking}
                onCheck={onCheck}
              />
            )}
          </AddressCard>
          {phase === "creating" ? (
            <PrimaryGradientButton
              title="Waiting..."
              isDisabled
              className="ww-deposit-sheet__cta"
              onClick={() => {}}
            />
          ) : phase === "ready" ? (
            <>
              <PrimaryGradientButton
                title={copiedNow ? "Address copied!" : "Copy address"}
                leadingIcon={copiedNow ? "check" : "file-copy"}
                isDisabled={!canCopy}
                onClick={onCopy}
                className="ww-deposit-sheet__cta"
                testId="deposit-copy"
              />
              {onPayWithWallet && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit-sheet__check"
                  disabled={!canCopy}
                  onClick={onPayWithWallet}
                  data-testid="deposit-pay-with-wallet"
                >
                  <Icon name="wallet" size={11} />
                  {walletLabel}
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__btn ww-deposit-sheet__ghost ww-deposit-sheet__ghost--wide"
              onClick={onCopy}
            >
              {copied ? "Address copied!" : "Copy address again"}
            </button>
          )}
          {phase !== "waiting" && (
            <LimitsDrawer summary={`Up to ${limitNow} right now`}>{limits}</LimitsDrawer>
          )}
        </>
      )}
    </Modal>
  )
}
