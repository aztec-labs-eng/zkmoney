import { useEffect, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { getAddress, isAddress, type Address } from "viem"
import {
  ContactStorage,
  L1_PLACEHOLDER_NAME,
  useBalance,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { getOxideTuple } from "../../config/oxideTuple"
import { fireEvent } from "../../lib/analytics"
import { shortAddr, tokenAmount, usd } from "../../ui/format"
import { ScreeningNotice, useScreenedAddress } from "../../ui/screening"
import { WithdrawalDetailModal } from "../../ui/screens/WithdrawalDetailModal"
import { useL1Wallet } from "../deposit/l1Wallet"
import { isDesktopL1SubmitActive } from "../../platform/desktopBridge"
import { useWithdrawals } from "./useWithdrawals"
import { WithdrawToWalletModal } from "./WithdrawToWalletModal"
import {
  FEE_UNAVAILABLE_COPY,
  SwapFeeNote,
  useSwapSimulation,
  withdrawalFeeDisplay,
} from "./withdrawQuote"
import { useEthRecipientHasCode } from "./ethRecipientCheck"
import { WithdrawalAssetPicker } from "./WithdrawalAssetPicker"
import {
  withdrawalReceiveAsset,
  withdrawalReceiveAssets,
  type WithdrawalReceiveAsset,
} from "./withdrawAssets"
import {
  isKnownDestination,
  useAddressHistories,
  useAddressHistory,
  type AddressHistory,
} from "./addressHistory"
import { ETHERFI_URL, type WithdrawMethod } from "./withdrawMethods"
import { PrivacyPill } from "./WithdrawMethodScreen"
import ethIcon from "../../assets/deposit/ethereum.webp"
import connectIcon from "../../assets/deposit/eth-fill.svg"

export interface SavedL1Wallet {
  address: Address
  name: string
}

/** Most-recent L1 wallet contacts (saved recipients + deposit funders), tombstones hidden. */
export function useSavedL1Wallets(limit = 3): SavedL1Wallet[] {
  const [wallets, setWallets] = useState<SavedL1Wallet[]>([])
  useEffect(() => {
    ContactStorage.get()
      .getEntries()
      .then((entries) => {
        const rows = entries
          .filter((e) => e.addressKind === "ethereum-l1" && !!e.l1Wallet)
          .filter((e) => {
            const w = e.l1Wallet!
            return !w.deletedAt || (w.lastUsedAt ?? 0) > w.deletedAt
          })
          .sort((a, b) => (b.l1Wallet!.lastUsedAt ?? 0) - (a.l1Wallet!.lastUsedAt ?? 0))
          .slice(0, limit)
          .map((e) => ({ address: e.address as Address, name: e.name }))
        setWallets(rows)
      })
      .catch(() => {})
  }, [limit])
  return wallets
}

/** How many connected accounts get an L1 history probe; the rest stay unmarked. */
const PROBED_ACCOUNTS = 5

const HISTORY_LABEL: Record<AddressHistory, string> = {
  unknown: "Checking…",
  fresh: "No onchain history",
  used: "Has onchain history",
}

/**
 * Withdraw to L1: name (optional) + recipient address — typed, pasted, picked from the connected
 * wallet, or picked from a saved L1 wallet — then amount → confirm → sponsored burn in
 * `WithdrawToWalletModal`. Finalization is oxide's relayer; the detail sheet that opens on success
 * tracks the record through the same phases the Activity tab shows.
 *
 * `method` is the shortcut the chooser handed over: it sets the opening asset, which picker (saved
 * wallets, connected accounts, the EtherFi link) leads, and which privacy notices the address gets.
 * Without one this is the plain address form on the direct route.
 */
export function WithdrawScreen({ method }: { method?: WithdrawMethod }) {
  const config = getConfig()
  const navigate = useNavigate()
  const location = useLocation()
  // Prefill from contact-detail navigation; the form's own isAddress gate validates it.
  const prefill = (location.state ?? {}) as { recipient?: string; alias?: string }
  const [walletName, setWalletName] = useState(prefill.alias ?? method?.defaultName ?? "")
  const [recipient, setRecipient] = useState(prefill.recipient ?? "")
  const openingAsset: WithdrawalReceiveAsset = method?.defaultAsset ?? "DAI"
  const [receiveAsset, setReceiveAsset] = useState<WithdrawalReceiveAsset>(openingAsset)
  const [amountOpen, setAmountOpen] = useState(false)
  // The record just submitted; the detail sheet tracks its live store row from here.
  const [done, setDone] = useState<WithdrawalRecord>()

  const freshFlow = method?.id === "fresh"
  const etherfiFlow = method?.id === "etherfi"

  const { walletAsset } = useBalance()
  // Arms the chain watcher and live-updates the open detail sheet as phases advance.
  const { records } = useWithdrawals()
  // Every saved wallet feeds the reuse check; the picker shows the recent three.
  const savedAll = useSavedL1Wallets(Infinity)
  const saved = savedAll.slice(0, 3)
  // Connected-wallet pick — withdrawing back to the wallet you funded from is the common case,
  // and the injected provider already knows it.
  const l1 = useL1Wallet({ expectedChainId: config.l1ChainId, rpcUrl: config.l1RpcUrl })
  // The desktop launcher's Chrome profile carries no wallet extension, so there is nothing to
  // connect — the typed/saved paths remain.
  const bridgeMode = isDesktopL1SubmitActive()
  // Every form that asks for a recipient offers the wallet as a way to name one. EtherFi does
  // not: its destination is copied out of EtherFi, never held here.
  const showConnect = !!method && !etherfiFlow && !bridgeMode

  const validRecipient = isAddress(recipient)
  // The fee row states the same all-in figure the amount and confirm steps do, so switching the
  // receive asset here cannot promise the direct route's fee and then charge the swap route's floor.
  // A route that cannot be priced is closed here, before an amount is ever typed.
  const quote = useSwapSimulation({
    receiveAsset,
    recipient: validRecipient ? getAddress(recipient) : undefined,
    network: config.network,
  })
  const feeDisplay = withdrawalFeeDisplay(quote)
  const feeUnavailable = quote.status === "unavailable"
  const ethRecipientIsContract = useEthRecipientHasCode(recipient, receiveAsset === "ETH")
  // Screen the recipient once it parses as an address; typing and the picks all land here.
  const {
    verdict: screening,
    cleared: recipientCleared,
    rescreen,
  } = useScreenedAddress(validRecipient ? getAddress(recipient) : null, "withdraw", {
    debounceMs: 300,
  })

  // Reuse is what a fresh destination is meant to avoid, so both flows that promise one probe L1.
  const knownDestination = validRecipient && isKnownDestination(recipient, savedAll, records)
  const history = useAddressHistory(recipient, freshFlow)
  const accounts = showConnect ? l1.accounts.slice(0, PROBED_ACCOUNTS) : []
  const accountHistories = useAddressHistories(accounts)

  useEffect(() => {
    fireEvent("withdraw_opened", method ? { method: method.id } : undefined)
  }, [method])

  // A swap asset this deployment cannot route falls back to the direct one before a fee is promised.
  useEffect(() => {
    if (withdrawalReceiveAsset(openingAsset).direct) return
    let active = true
    const fallBack = () =>
      setReceiveAsset((current) => (current === openingAsset ? "DAI" : current))
    getOxideTuple(config)
      .then((tuple) => {
        if (active && !withdrawalReceiveAssets(tuple).some((o) => o.id === openingAsset)) fallBack()
      })
      .catch(() => {
        if (active) fallBack()
      })
    return () => {
      active = false
    }
  }, [openingAsset, config])

  // Connecting is itself a pick: fill the row, leaving anything typed or prefilled alone.
  const connected = showConnect && !freshFlow ? l1.account : null
  useEffect(() => {
    if (!connected) return
    setRecipient((r) => r || connected)
    setWalletName((n) => n || l1.walletName || "")
  }, [connected])

  const pick = (wallet: SavedL1Wallet) => {
    setRecipient(wallet.address)
    setWalletName(wallet.name === L1_PLACEHOLDER_NAME ? "" : wallet.name)
  }

  const pickAccount = (account: Address) => {
    l1.selectAccount(account)
    setRecipient(account)
    setWalletName((n) => n || l1.walletName || "")
  }

  const paste = () =>
    navigator.clipboard
      .readText()
      .then((text) => setRecipient(text.trim()))
      .catch(() => {})

  const liveRecord = done ? records.find((r) => r.localId === done.localId) ?? done : undefined

  const connectCard = (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-deposit__connect"
      onClick={() => {
        if (!connected) return void l1.connect()
        setRecipient(connected)
        setWalletName(l1.walletName ?? "")
      }}
    >
      <span className="ww-deposit__connect-icon">
        <img src={connectIcon} alt="" width={24} height={24} />
      </span>
      <span className="ww-deposit__connect-text">
        <b>{l1.account ? "Use your connected wallet" : "Connect your wallet"}</b>
        <span>
          {l1.account
            ? `${l1.walletName ?? "Wallet"} · ${shortAddr(l1.account)}`
            : "Use WalletConnect, Rainbow, or MetaMask"}
        </span>
      </span>
      <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
    </button>
  )

  return (
    <div className="ww-panel ww-deposit ww-withdraw">
      <div className="ww-deposit__stealth">
        <div className="ww-wform__head">
          {method && (
            <button
              type="button"
              className="zkm-btn-reset ww-wform__back"
              onClick={() => navigate("/withdraw")}
            >
              <Icon name="chevron-left" size={14} />
              Change method
            </button>
          )}
          <GradientText size={24} weight={700}>
            {method?.title ?? "Withdraw"}
          </GradientText>
          {method && <PrivacyPill level={method.privacy} />}
        </div>

        {etherfiFlow && (
          <a
            className="zkm-pressable ww-deposit__connect ww-wform__external"
            href={ETHERFI_URL}
            target="_blank"
            rel="noreferrer"
          >
            <span className="ww-deposit__connect-icon">
              <Icon name="bank" size={24} color="#fff" />
            </span>
            <span className="ww-deposit__connect-text">
              <b>Open EtherFi</b>
              <span>
                Copy the deposit address from your EtherFi account, then paste it below. EtherFi
                takes USDC and USDT on Ethereum only.
              </span>
            </span>
            <Icon name="share-box" size={16} color="var(--text-secondary)" />
          </a>
        )}

        {showConnect && (
          <div className="ww-wform__connect">
            {connectCard}
            {l1.account && accounts.length > 0 && (
              <div className="ww-withdraw__saved">
                <span className="ww-withdraw__saved-title">Pick a destination</span>
                {accounts.map((account) => {
                  const accountHistory = accountHistories[account.toLowerCase()] ?? "unknown"
                  return (
                    <button
                      key={account}
                      type="button"
                      className="zkm-btn-reset zkm-pressable ww-withdraw__saved-row"
                      aria-pressed={recipient.toLowerCase() === account.toLowerCase()}
                      onClick={() => pickAccount(account)}
                    >
                      <Icon name="wallet" size={18} color="var(--text-secondary)" />
                      <b>{shortAddr(account)}</b>
                      <span className={`ww-wform__history ww-wform__history--${accountHistory}`}>
                        {HISTORY_LABEL[accountHistory]}
                      </span>
                    </button>
                  )
                })}
                <p className="ww-wform__hint">
                  Choose a fresh, unused address for the best privacy.
                </p>
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit__disconnect"
                  onClick={() => void l1.switchAccount()}
                >
                  Connect another account
                </button>
              </div>
            )}
          </div>
        )}

        <div className="ww-deposit__fields">
          <label className="ww-withdraw__field">
            <span>{method?.nameLabel ?? "Wallet name (optional)"}</span>
            <span className="ww-withdraw__box">
              <input
                placeholder={method?.namePlaceholder ?? "e.g. Rainbow"}
                value={walletName}
                onChange={(e) => setWalletName(e.target.value)}
              />
            </span>
          </label>
          <label className="ww-withdraw__field">
            <span>Address</span>
            <span className="ww-withdraw__box">
              <input
                placeholder="Enter or paste address"
                spellCheck={false}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
              />
              {recipient ? (
                <button
                  type="button"
                  className="zkm-btn-reset ww-withdraw__clear"
                  aria-label="Clear address"
                  onClick={() => setRecipient("")}
                >
                  <Icon name="x" size={12} />
                </button>
              ) : (
                <button type="button" className="zkm-btn-reset ww-withdraw__paste" onClick={paste}>
                  Paste <Icon name="copy" size={12} />
                </button>
              )}
            </span>
          </label>
          {!freshFlow && saved.length > 0 && (
            <div className="ww-withdraw__saved">
              <span className="ww-withdraw__saved-title">Saved wallets</span>
              {saved.map((w) => (
                <button
                  key={w.address}
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-withdraw__saved-row"
                  onClick={() => pick(w)}
                >
                  <Icon name="wallet" size={18} color="var(--text-secondary)" />
                  <b>{w.name}</b>
                  <span>{shortAddr(w.address)}</span>
                </button>
              ))}
            </div>
          )}
          {knownDestination && (
            <p
              className={`ww-withdraw__warning${freshFlow ? "" : " ww-withdraw__warning--info"}`}
              role="status"
            >
              {freshFlow
                ? "This is not a fresh address — you have saved or withdrawn to it in zk.money before. Create a new address in your wallet and paste that instead."
                : "You've sent to this address before. Reusing a destination builds onchain history and lowers privacy."}
            </p>
          )}
          {freshFlow && validRecipient && !knownDestination && history === "used" && (
            <p className="ww-withdraw__warning" role="status">
              This address already has onchain activity: a balance, past transactions or code. For
              no links back to you, use a brand-new address.
            </p>
          )}
          {freshFlow && validRecipient && !knownDestination && history === "fresh" && (
            <p className="ww-wform__ok" role="status">
              <Icon name="shield-check" size={14} />
              No onchain history found for this address.
            </p>
          )}
          {etherfiFlow && validRecipient && (
            <p className="ww-withdraw__warning" role="status">
              EtherFi deposit addresses can change. Check in EtherFi that this is still your current
              deposit address before you confirm.
            </p>
          )}
          {validRecipient && !recipientCleared && (
            <ScreeningNotice
              verdict={screening}
              checkingCopy="Checking address…"
              blockedFallback="This address can't receive withdrawals."
              errorCopy="Couldn't verify this address."
              onRetry={rescreen}
            />
          )}
          {ethRecipientIsContract && (
            <p className="ww-withdraw__warning" role="status">
              This address is a contract. The ETH route pays it with a plain transfer, and a
              contract that rejects ETH would leave the funds stuck at the swap escrow. Pick a
              different address, or receive USDC or USDT instead.
            </p>
          )}
          <div className="ww-deposit__facts">
            <WithdrawalAssetPicker value={receiveAsset} onChange={setReceiveAsset} />
            <div className="ww-deposit__fact">
              <span>Network</span>
              <b>
                <img src={ethIcon} alt="" width={16} height={16} />
                Ethereum (ERC20)
              </b>
            </div>
            <hr className="ww-divider" />
            <div className="ww-deposit__fact">
              <span>Fee</span>
              <b>
                {feeDisplay === undefined
                  ? "--"
                  : `${tokenAmount(feeDisplay)} ${walletAsset?.symbol ?? "zkUSD"}`}
              </b>
            </div>
            {receiveAsset === "DAI" ? (
              feeUnavailable && (
                <p className="ww-withdraw__warning" role="status">
                  {FEE_UNAVAILABLE_COPY}
                </p>
              )
            ) : (
              <SwapFeeNote state={quote} />
            )}
          </div>
          <PrimaryGradientButton
            title="Continue"
            isDisabled={!validRecipient || !recipientCleared || feeUnavailable}
            onClick={() => setAmountOpen(true)}
            style={{ width: "100%", height: 48 }}
          />
        </div>
      </div>

      {!method && !bridgeMode && (
        <>
          <div className="ww-deposit__or">
            <hr className="ww-divider" />
            <span>or</span>
            <hr className="ww-divider" />
          </div>
          {connectCard}
          {l1.account && (
            <button
              type="button"
              className="zkm-btn-reset ww-deposit__disconnect"
              onClick={l1.disconnect}
            >
              Disconnect
            </button>
          )}
        </>
      )}

      {amountOpen && validRecipient && (
        <WithdrawToWalletModal
          recipient={getAddress(recipient)}
          walletName={walletName.trim() || undefined}
          receiveAsset={receiveAsset}
          onClose={() => setAmountOpen(false)}
          onDone={(record) => {
            setAmountOpen(false)
            setDone(record)
            setRecipient("")
            setWalletName("")
          }}
        />
      )}

      {liveRecord && (
        <WithdrawalDetailModal
          record={liveRecord}
          amount={`-${usd(Number.parseFloat(liveRecord.amount))}`}
          onClose={() => setDone(undefined)}
        />
      )}
    </div>
  )
}
