import { useState } from "react"
import { parseUnits } from "viem"
import {
  UNREAD,
  WalletError,
  useStore,
  type Failure,
  type PeerCashPlatform,
  type PeerCashSale,
} from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { errorMessage } from "../../../errors/catalog"
import { fmt } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { Warning } from "../../../ui/Warning"
import shared from "../peerCash.copy"
import copy from "./PeerCashForm.copy"

const USDC_DECIMALS = 6
const AMOUNT = /^\d+(\.\d{0,6})?$/

export const appName = (platform: string) => shared.apps[platform] ?? platform

/** USDC base units for a typed amount; undefined while it isn't one. */
function usdcAtomic(typed: string): bigint | undefined {
  const value = typed.trim()
  return AMOUNT.test(value) ? parseUnits(value, USDC_DECIMALS) : undefined
}

function Chips({
  label,
  options,
  value,
  name,
  onChange,
}: {
  label: string
  options: readonly string[]
  value: string | undefined
  name: (option: string) => string
  onChange: (option: string) => void
}) {
  return (
    <div className="ww-withdraw__field">
      <span>{label}</span>
      <div className="zkm-amount-chips" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            aria-checked={option === value}
            className={
              "zkm-btn-reset zkm-pressable zkm-amount-chip zkm-amount-chip--flat" +
              (option === value ? " zkm-amount-chip--selected" : "")
            }
            onClick={() => onChange(option)}
          >
            {name(option)}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * Who buyers pay and how much USDC to sell. `onSubmit` gets the typed amount too, for the
 * withdrawal to open with.
 */
export function PeerCashForm({
  busy,
  failure,
  onSubmit,
}: {
  busy: boolean
  failure?: Failure
  onSubmit: (sale: PeerCashSale, amount: bigint, typed: string) => void
}) {
  const { page } = useSession()
  const apps = useStore(page.peerCash?.platforms() ?? UNREAD)
  const [platform, setPlatform] = useState<PeerCashPlatform>()
  const [currency, setCurrency] = useState<string>()
  const [payee, setPayee] = useState("")
  const [typed, setTyped] = useState("")

  const amount = usdcAtomic(typed)
  const estimate = useStore(
    currency && amount ? page.peerCash?.estimate(currency, String(amount)) ?? UNREAD : UNREAD,
  )
  const pick = (id: string) => {
    if (apps.status !== "ready") return
    const next = apps.value.find((p) => p.platform === id)
    setPlatform(next)
    setCurrency(next?.currencies.length === 1 ? next.currencies[0] : undefined)
  }
  const name = platform ? appName(platform.platform) : ""
  const ready = !!platform && !!currency && !!payee.trim() && amount !== undefined && amount > 0n

  return (
    <>
      <div className="ww-fund__fields">
        {apps.status === "ready" ? (
          <Chips
            label={copy.app}
            options={apps.value.map((p) => p.platform)}
            value={platform?.platform}
            name={appName}
            onChange={pick}
          />
        ) : (
          <span className="ww-fund__label">
            {apps.status === "failed" ? copy.appsFailed : copy.loadingApps}
          </span>
        )}
        {platform && platform.currencies.length > 1 && (
          <Chips
            label={copy.currency}
            options={platform.currencies}
            value={currency}
            name={(c) => c}
            onChange={setCurrency}
          />
        )}
        {platform && (
          <label className="ww-withdraw__field">
            <span>{fmt(copy.payee, { app: name })}</span>
            <span className="ww-withdraw__box">
              <input
                aria-label={fmt(copy.payee, { app: name })}
                placeholder={platform.payeeHint}
                spellCheck={false}
                autoCapitalize="off"
                value={payee}
                onChange={(e) => setPayee(e.target.value)}
              />
            </span>
          </label>
        )}
        <label className="ww-withdraw__field">
          <span>{copy.amount}</span>
          <span className="ww-withdraw__box">
            <input
              aria-label={copy.amount}
              placeholder={copy.amountPlaceholder}
              inputMode="decimal"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </span>
        </label>
        {typed.trim() && amount === undefined && (
          <span className="ww-pay__error">{copy.notAnAmount}</span>
        )}
        {estimate.status === "ready" && currency && (
          <small>
            {fmt(copy.estimate, {
              amount: estimate.value.receiveAmount.toFixed(2),
              currency,
            })}
          </small>
        )}
        {platform && (
          <Warning title={copy.handleSeen.title} tone="warning" role="status">
            <p>{fmt(copy.handleSeen.body, { app: name })}</p>
          </Warning>
        )}
        <Warning title={copy.keepOpen.title} tone="info" role="status">
          <p>{copy.keepOpen.body}</p>
        </Warning>
        {failure && (
          <span className="ww-pay__error">{errorMessage(new WalletError(failure.code))}</span>
        )}
      </div>
      <PrimaryGradientButton
        title={busy ? copy.checking : copy.continue}
        isDisabled={!ready || busy}
        onClick={() =>
          platform &&
          currency &&
          amount !== undefined &&
          onSubmit({ platform: platform.platform, currency, payee: payee.trim() }, amount, typed)
        }
        style={{ width: "100%", height: 48 }}
      />
    </>
  )
}
