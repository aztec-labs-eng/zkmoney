import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { parseUnits, type Address } from "viem"
import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import {
  PERPS_ACCESS_VERSION,
  PERPS_DISCLOSURE,
  PERPS_RESTRICTED_REGIONS,
  PERPS_RISK_COPY,
  USDC_DECIMALS,
  perpsAccessGranted,
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  type HyperliquidAccountState,
  type PerpsFundingQuote,
  type PerpsReturnQuote,
} from "@obsidion/front-core"
import { shortL1Addr, usdAtomic } from "../../ui/format"
import { useBack } from "../../ui/hooks"
import { Modal } from "../../ui/Modal"
import { Warning } from "../../ui/Warning"
import { loadWalletIdentity } from "../identity/walletIdentity"
import {
  PerpsQuoteChangedError,
  exportHyperliquidKey,
  fundHyperliquid,
  hyperliquidKey,
  moveSpotToPerp,
  quoteHyperliquidFunding,
  quoteHyperliquidReturn,
  readHyperliquidAccount,
  readPerpsAccess,
  returnFromHyperliquid,
  writePerpsAccess,
  type PerpsFundingStage,
} from "./perpsGateway"

const DAI_DECIMALS = 18

const STAGE_COPY: Record<PerpsFundingStage, string> = {
  building: "Preparing the transfer…",
  proving: "Proving the transfer…",
  submitting: "Sending…",
}

function parseAmount(value: string, decimals: number): bigint | undefined {
  try {
    const parsed = parseUnits(value.trim() || "0", decimals)
    return parsed > 0n ? parsed : undefined
  } catch {
    return undefined
  }
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** The disclosure and the regional declaration the route needs once per version. */
function PerpsAccessGate({ onAccept }: { onAccept: () => void }) {
  const [declared, setDeclared] = useState(false)
  return (
    <div className="ww-fund__fields">
      <p className="ww-sheet__note">{PERPS_DISCLOSURE.separation}</p>
      <Warning tone="warning" title={PERPS_DISCLOSURE.title}>
        <ul>
          {PERPS_DISCLOSURE.public.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p>{PERPS_DISCLOSURE.advice}</p>
      </Warning>
      <p className="ww-sheet__note">{PERPS_RISK_COPY}</p>
      <label className="ww-deposit-warning__again">
        <input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} />
        I am not located in, or a resident of, {PERPS_RESTRICTED_REGIONS.join("; ")}.
      </label>
      <PrimaryGradientButton isDisabled={!declared} onClick={onAccept} title={"Continue"} />
    </div>
  )
}

function AccountFacts({ address, state }: { address: Address; state?: HyperliquidAccountState }) {
  return (
    <div className="ww-sheet__facts">
      <div className="ww-deposit__input ww-sheet__fact">
        <span>Hyperliquid account</span>
        <b style={{ fontSize: 14 }}>{shortL1Addr(address)}</b>
      </div>
      <div className="ww-deposit__input ww-sheet__fact">
        <span>Trading balance</span>
        <b style={{ fontSize: 14 }}>{state ? `$${state.perpEquity}` : "—"}</b>
      </div>
      <div className="ww-deposit__input ww-sheet__fact">
        <span>Arrived, not yet in trading</span>
        <b style={{ fontSize: 14 }}>{state ? `$${state.spotUsdc}` : "—"}</b>
      </div>
      {state?.positions.length ? (
        <table className="ww-perps__positions">
          <thead>
            <tr>
              <th>Market</th>
              <th>Size</th>
              <th>Value</th>
              <th>PnL</th>
              <th>Liquidation</th>
            </tr>
          </thead>
          <tbody>
            {state.positions.map((position) => (
              <tr key={position.coin}>
                <td>
                  {position.coin} {position.leverage}x
                </td>
                <td>{position.size}</td>
                <td>${position.positionValue}</td>
                <td>${position.unrealizedPnl}</td>
                <td>{position.liquidationPrice ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="ww-sheet__note">No open positions.</p>
      )}
    </div>
  )
}

type Pane = "account" | "fund" | "return" | "key"

/**
 * The wallet's Hyperliquid account: its public balances and positions, and the moves in and out of it. Trading
 * happens on Hyperliquid itself, signed with the account key the wallet shows on request.
 */
export function PerpsScreen() {
  const navigate = useNavigate()
  const close = useBack("/withdraw")
  const { obsidionWallet } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService } = useAssetContext()
  const { contractService } = useContractServiceContext()
  const owner = obsidionAccount?.getAddress().toString()
  const [granted, setGranted] = useState(
    () => !!owner && perpsAccessGranted(readPerpsAccess(owner)),
  )
  const [address, setAddress] = useState<Address>()
  const [state, setState] = useState<HyperliquidAccountState>()
  const [pane, setPane] = useState<Pane>("account")
  const [amount, setAmount] = useState("")
  const [fundQuote, setFundQuote] = useState<PerpsFundingQuote>()
  const [returnQuote, setReturnQuote] = useState<PerpsReturnQuote>()
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const [secret, setSecret] = useState<string>()
  const [keyRiskAccepted, setKeyRiskAccepted] = useState(false)

  useEffect(() => {
    if (owner) setGranted(perpsAccessGranted(readPerpsAccess(owner)))
  }, [owner])

  const refresh = useCallback(async (account: Address) => {
    try {
      setState(await readHyperliquidAccount(account))
    } catch (err) {
      setError(`Hyperliquid did not answer: ${errorText(err)}`)
    }
  }, [])

  useEffect(() => {
    if (!granted) return
    let cancelled = false
    hyperliquidKey().then(
      (key) => {
        if (cancelled) return
        setAddress(key.address)
        void refresh(key.address)
      },
      (err) => !cancelled && setError(errorText(err)),
    )
    return () => {
      cancelled = true
    }
  }, [granted, refresh])

  const daiAmount = useMemo(() => parseAmount(amount, DAI_DECIMALS), [amount])
  const usdcAmount = useMemo(() => parseAmount(amount, USDC_DECIMALS), [amount])

  const open = (next: Pane) => {
    setPane(next)
    setAmount("")
    setFundQuote(undefined)
    setReturnQuote(undefined)
    setError(undefined)
  }

  const run = async (label: string, task: () => Promise<void>) => {
    setBusy(label)
    setError(undefined)
    try {
      await task()
    } catch (err) {
      if (err instanceof PerpsQuoteChangedError) setFundQuote(err.quote)
      setError(errorText(err))
    } finally {
      setBusy(undefined)
    }
  }

  const accept = () => {
    if (!owner) return
    writePerpsAccess(owner, { version: PERPS_ACCESS_VERSION, acceptedAt: Date.now() })
    setGranted(true)
  }

  const ready = !!(obsidionWallet && obsidionAccount && tokenService && contractService && address)
  const tag = loadWalletIdentity()?.handle

  let body
  if (!granted) {
    body = <PerpsAccessGate onAccept={accept} />
  } else if (!address) {
    body = error ? (
      <span className="ww-pay__error">{error}</span>
    ) : (
      <p className="ww-sheet__note">Opening…</p>
    )
  } else if (pane === "account") {
    const spot = state ? parseAmount(state.spotUsdc, USDC_DECIMALS) : undefined
    body = (
      <div className="ww-fund__fields">
        <AccountFacts address={address} state={state} />
        <p className="ww-sheet__note">{PERPS_DISCLOSURE.public[0]}</p>
        {error && <span className="ww-pay__error">{error}</span>}
        <PrimaryGradientButton
          isDisabled={!ready}
          onClick={() => open("fund")}
          title={"Fund from zk.money"}
        />
        {spot && (
          <button
            type="button"
            className="zkm-btn-reset ww-withdraw__paste"
            disabled={!!busy}
            onClick={() =>
              void run("Moving", () => moveSpotToPerp(spot).then(() => refresh(address)))
            }
          >
            {busy ?? `Move $${state!.spotUsdc} to trading`}
          </button>
        )}
        <button
          type="button"
          className="zkm-btn-reset ww-withdraw__paste"
          onClick={() => open("return")}
        >
          Return to zk.money
        </button>
        <button
          type="button"
          className="zkm-btn-reset ww-withdraw__paste"
          onClick={() => open("key")}
        >
          Trade on Hyperliquid
        </button>
      </div>
    )
  } else if (pane === "fund") {
    body = (
      <div className="ww-fund__fields">
        <label className="ww-deposit__input ww-fund__amount">
          <span>
            <input
              aria-label="Amount to fund"
              inputMode="decimal"
              placeholder="$0.00"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value)
                setFundQuote(undefined)
              }}
            />
          </span>
        </label>
        {fundQuote && (
          <div className="ww-sheet__facts">
            <div className="ww-deposit__input ww-sheet__fact">
              <span>Sent from your balance</span>
              <b style={{ fontSize: 14 }}>{usdAtomic(fundQuote.amount)}</b>
            </div>
            <div className="ww-deposit__input ww-sheet__fact">
              <span>L1 and bridge fees</span>
              <b style={{ fontSize: 14 }}>
                {usdAtomic(fundQuote.withdrawalFee + fundQuote.releaseTip + fundQuote.escrowTip)} +{" "}
                {usdAtomic(fundQuote.maxFee, USDC_DECIMALS)}
              </b>
            </div>
            {fundQuote.destination.deliveryFee > 0n && (
              <div className="ww-deposit__input ww-sheet__fact">
                <span>Hyperliquid account activation</span>
                <b style={{ fontSize: 14 }}>
                  {usdAtomic(fundQuote.destination.deliveryFee, USDC_DECIMALS)}
                </b>
              </div>
            )}
            <div className="ww-deposit__input ww-sheet__fact">
              <span>Arrives on Hyperliquid, at least</span>
              <b style={{ fontSize: 14 }}>{usdAtomic(fundQuote.minReceived, USDC_DECIMALS)} USDC</b>
            </div>
            <p className="ww-sheet__note">{PERPS_DISCLOSURE.public[1]}</p>
          </div>
        )}
        {error && <span className="ww-pay__error">{error}</span>}
        {fundQuote ? (
          <PrimaryGradientButton
            isDisabled={!!busy || !ready}
            onClick={() =>
              void run("Sending", async () => {
                await fundHyperliquid(
                  {
                    wallet: obsidionWallet!,
                    account: obsidionAccount!,
                    contractService: contractService!,
                    tokenService: tokenService!,
                  },
                  fundQuote,
                  (stage) => setBusy(STAGE_COPY[stage]),
                )
                navigate("/")
              })
            }
            title={busy ?? "Confirm"}
          />
        ) : (
          <PrimaryGradientButton
            isDisabled={!daiAmount || !!busy}
            onClick={() =>
              void run("Pricing", async () =>
                setFundQuote(await quoteHyperliquidFunding(address, daiAmount!)),
              )
            }
            title={busy ?? "Review"}
          />
        )}
        <button type="button" className="zkm-btn-reset" onClick={() => open("account")}>
          Back
        </button>
      </div>
    )
  } else if (pane === "return") {
    body = (
      <div className="ww-fund__fields">
        <p className="ww-sheet__note">
          USDC leaves your Hyperliquid trading balance for a fresh zk.money deposit address, then
          joins your private balance. Close positions first: only the withdrawable amount ($
          {state?.perpWithdrawable ?? "—"}) can leave.
        </p>
        <label className="ww-deposit__input ww-fund__amount">
          <span>
            <input
              aria-label="Amount to return"
              inputMode="decimal"
              placeholder="$0.00"
              value={amount}
              onChange={(e) => {
                setAmount(e.target.value)
                setReturnQuote(undefined)
              }}
            />
          </span>
        </label>
        {returnQuote && (
          <div className="ww-sheet__facts">
            <div className="ww-deposit__input ww-sheet__fact">
              <span>Circle forwarding fee, at most</span>
              <b style={{ fontSize: 14 }}>{usdAtomic(returnQuote.forwardingFee, USDC_DECIMALS)}</b>
            </div>
            <div className="ww-deposit__input ww-sheet__fact">
              <span>Arrives before Hyperliquid's fee</span>
              <b style={{ fontSize: 14 }}>
                {usdAtomic(returnQuote.arrivesBeforeHyperliquidFee, USDC_DECIMALS)}
              </b>
            </div>
            <p className="ww-sheet__note">{PERPS_DISCLOSURE.public[1]}</p>
          </div>
        )}
        {!tag && (
          <span className="ww-pay__error">Claim your zk.money name before you return funds.</span>
        )}
        {error && <span className="ww-pay__error">{error}</span>}
        {returnQuote ? (
          <PrimaryGradientButton
            isDisabled={!!busy || !tag || !ready}
            onClick={() =>
              void run("Sending", async () => {
                await returnFromHyperliquid(
                  { wallet: obsidionWallet!, contractService: contractService! },
                  { tag: tag!, amount: returnQuote.amount, from: "perp" },
                )
                navigate("/")
              })
            }
            title={busy ?? "Confirm"}
          />
        ) : (
          <PrimaryGradientButton
            isDisabled={!usdcAmount || !!busy}
            onClick={() =>
              void run("Pricing", async () =>
                setReturnQuote(await quoteHyperliquidReturn(usdcAmount!)),
              )
            }
            title={busy ?? "Review"}
          />
        )}
        <button type="button" className="zkm-btn-reset" onClick={() => open("account")}>
          Back
        </button>
      </div>
    )
  } else {
    body = (
      <div className="ww-fund__fields">
        <p className="ww-sheet__note">
          zk.money has no trading screen. To trade, import this account's key into a wallet and
          connect it to Hyperliquid. The key controls only this Hyperliquid account. Anyone who has
          it can trade and withdraw its funds, so never share it.
        </p>
        {secret ? (
          <code className="ww-perps__key">{secret}</code>
        ) : (
          <label className="ww-deposit-warning__again">
            <input
              type="checkbox"
              checked={keyRiskAccepted}
              onChange={(e) => setKeyRiskAccepted(e.target.checked)}
            />
            I understand that anyone with this key can withdraw everything in this Hyperliquid
            account.
          </label>
        )}
        {!secret && (
          <PrimaryGradientButton
            isDisabled={!keyRiskAccepted || !!busy}
            onClick={() =>
              void run("Unlocking", async () => {
                const { privateKey } = await exportHyperliquidKey()
                setSecret(privateKey)
              })
            }
            title={busy ?? "Show the key"}
          />
        )}
        {error && <span className="ww-pay__error">{error}</span>}
        <button
          type="button"
          className="zkm-btn-reset"
          onClick={() => {
            setSecret(undefined)
            setKeyRiskAccepted(false)
            open("account")
          }}
        >
          Back
        </button>
      </div>
    )
  }

  return (
    <Modal variant="bare" label="Hyperliquid" className="ww-deposit-warning" onClose={close}>
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={close} />
      </div>
      <div className="ww-sheet__title" style={{ gap: 10 }}>
        <GradientText size={24} weight={700}>
          Hyperliquid
        </GradientText>
        <small>Fund a separate trading account from your private balance, and bring it back.</small>
      </div>
      {body}
    </Modal>
  )
}
