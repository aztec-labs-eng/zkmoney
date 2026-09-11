import { useEffect, useState, type ReactNode } from "react"
import { erc20Abi, type Address } from "viem"
import { Icon } from "@obsidion/web-ds"
import { showReportableError } from "../../../errors/errorModal"
import { shortAddr } from "../../../ui/format"
import { useCopy } from "../../../ui/hooks"
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import { getL1Clients, useL1Wallet } from "../../deposit/l1Wallet"
import { reportRegistrationDepositShown } from "../registrationFunnel"
import { buildErc20TransferUri, buildErc20TransferUriWithoutAmount } from "../../requests/eip681"
import connectIcon from "../../../assets/deposit/eth-fill.svg"

/** `0x4a88F2...3d6A9f`. The full address rides the copy button's label and title. */
function shorten(address: Address): string {
  return `${address.slice(0, 8)}...${address.slice(-6)}`
}

/**
 * Where to send: one ringed row, the address short enough to check against a wallet's own display
 * and one tap to copy in full. The live check sits at its right.
 */
export function DepositAddressRow({
  address,
  note,
}: {
  address: Address
  /** Small line under the row, right-aligned: when it was last checked, and the retry. */
  note?: ReactNode
}) {
  const { copied, copy } = useCopy()
  useEffect(() => {
    reportRegistrationDepositShown(address)
  }, [address])
  return (
    <>
      <div className="ww-send-to">
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-send-to__copy"
          aria-label={`Copy deposit address ${address}`}
          title={address}
          onClick={() => copy(address)}
        >
          <span className="ww-send-to__label">Send to</span>
          <span className="ww-send-to__value">{shorten(address)}</span>
          <span className="ww-send-to__icon" aria-live="polite">
            {copied ? (
              <Icon name="check-circle" size={16} color="var(--accent-green)" />
            ) : (
              <Icon name="copy" size={16} color="#fff" />
            )}
          </span>
        </button>
      </div>
      {note != null && <div className="ww-send-to__note">{note}</div>}
    </>
  )
}

/** A touch device has a wallet app to hand, not a browser extension to connect. */
function useCoarsePointer(): boolean {
  const query = "(pointer: coarse)"
  const [coarse, setCoarse] = useState(() => window.matchMedia?.(query).matches ?? false)
  useEffect(() => {
    const mq = window.matchMedia?.(query)
    if (!mq) return
    const onChange = () => setCoarse(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])
  return coarse
}

interface PayTarget {
  address: Address
  token: Address
  chainId: number
  /** Base units; zero means the sender picks the amount. */
  total: bigint
}

/**
 * How to pay. On a touch device the pill hands an EIP-681 URI to a wallet on the same device; on
 * a desktop it connects a wallet over RainbowKit and sends the exact amount in one tap.
 */
export function DepositPayBlock({
  note,
  ...target
}: PayTarget & {
  /** Sits above the pill, where the design puts the network warning. */
  note?: ReactNode
}) {
  const onDevice = useCoarsePointer()
  const { address, token, chainId, total } = target
  const payUri =
    total > 0n
      ? buildErc20TransferUri({ token, chainId, to: address, rawAmount: total })
      : buildErc20TransferUriWithoutAmount({ token, chainId, to: address })
  return (
    <>
      {note}
      {onDevice ? (
        <a className="zkm-pressable ww-qr-toggle" href={payUri}>
          <span>Open in wallet</span>
          <Icon name="wallet" size={20} color="#fff" />
        </a>
      ) : (
        <ConnectedWalletPay {...target} />
      )}
    </>
  )
}

/**
 * The deposit screen's connect row: RainbowKit to connect, then one click transfers `total` from
 * the screened account. The sheet's own check spots the deposit landing.
 */
function ConnectedWalletPay({ address, token, chainId, total }: PayTarget) {
  const l1 = useL1Wallet({ expectedChainId: chainId })
  const { verdict, cleared, rescreen } = useScreenedAddress(l1.account, "deposit")
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle")

  const pay = async () => {
    setState("sending")
    try {
      const { walletClient, account, chain } = await getL1Clients(chainId, l1.account ?? undefined)
      await walletClient.writeContract({
        address: token,
        abi: erc20Abi,
        functionName: "transfer",
        args: [address, total],
        account,
        chain,
      })
      setState("sent")
    } catch (e) {
      setState("idle")
      showReportableError(e, "registration:fund")
    }
  }

  // ponytail: an open amount has no one-click send; the connected wallet pays the address by hand.
  const title = !l1.account
    ? "Connect your wallet"
    : state === "sent"
    ? "Payment sent"
    : state === "sending"
    ? "Approve in your wallet…"
    : total === 0n
    ? "Wallet connected"
    : `Pay from ${l1.walletName ?? "wallet"}`
  const subtitle = !l1.account
    ? "Use WalletConnect, Rainbow, or MetaMask"
    : total === 0n
    ? "Send any amount to the address above"
    : shortAddr(l1.account)
  const disabled = !!l1.account && (state !== "idle" || !cleared || total === 0n)
  return (
    <>
      <div className="ww-deposit__or">
        <hr className="ww-divider" />
        <span>or</span>
        <hr className="ww-divider" />
      </div>
      {l1.account && !cleared && (
        <ScreeningNotice
          verdict={verdict}
          checkingCopy="Checking your wallet…"
          blockedFallback="This wallet can't be used to pay. Connect a different one."
          errorCopy="Couldn't verify your wallet."
          onRetry={rescreen}
        />
      )}
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-deposit__connect"
        disabled={disabled}
        onClick={() => void (l1.account ? pay() : l1.connect())}
      >
        <span className="ww-deposit__connect-icon">
          <img src={connectIcon} alt="" width={24} height={24} />
        </span>
        <span className="ww-deposit__connect-text">
          <b>{title}</b>
          <span>{subtitle}</span>
        </span>
        <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
      </button>
      {l1.account && state !== "sending" && (
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__disconnect"
          onClick={() => {
            setState("idle")
            l1.disconnect()
          }}
        >
          Disconnect
        </button>
      )}
    </>
  )
}
