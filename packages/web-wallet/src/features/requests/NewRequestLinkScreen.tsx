import { Fr } from "@aztec/aztec.js/fields"
import {
  RequestLinkMintError,
  useAssetContext,
  useAztecContext,
  type MintedRequestLink,
} from "@obsidion/front-core"
import {
  AmountChipRow,
  Card,
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  GlassRowCard,
  Icon,
  PrimaryGradientButton,
  ScreenNavBar,
  TextField,
} from "@obsidion/web-ds"
import { useState } from "react"
import { renderSVG } from "uqr"
import { showReportableError } from "../../errors/errorModal"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getRequestStorage } from "../../platform/xmtp/adapters"
import { useBack, useCopy } from "../../ui/hooks"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useTagPresentationPending } from "../onboarding/webRegistration"
import { createAndStoreRequestLink } from "./requestLinkCreation"

const MS_PER_DAY = 86_400_000

/** Create a serverless request link, persist its status row, then offer QR/copy/share. */
export function NewRequestLinkScreen() {
  const back = useBack("/")
  const identity = loadWalletIdentity()
  const claiming = useTagPresentationPending()
  const { rollupAddress } = useAztecContext()
  const { tokenService } = useAssetContext()
  const { copied, copy } = useCopy()

  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [expirationDays, setExpirationDays] = useState("7")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [result, setResult] = useState<MintedRequestLink>()

  const parsedAmount = amount.trim() ? Number(amount) : 0
  const validAmount = !amount.trim() || (Number.isFinite(parsedAmount) && parsedAmount >= 0)
  const parsedDays = Number(expirationDays)
  const validDays = Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 365
  const ready = !!identity?.handle && !claiming && !!rollupAddress && !!tokenService

  const create = async () => {
    if (!identity?.handle || claiming || !rollupAddress || !tokenService || !validDays) return
    setBusy(true)
    setError(undefined)
    try {
      const token = await tokenService.fetchTokenInformation()
      const minted = await createAndStoreRequestLink(
        {
          requestId: Fr.random().toString(),
          requesterTag: identity.handle,
          requesterAddress: identity.address,
          tokenAddress: token.address,
          tokenDecimals: token.decimals,
          tokenSymbol: token.symbol,
          networkId: rollupAddress,
          amountInput: amount,
          noteInput: note,
          durationMs: parsedDays * MS_PER_DAY,
          now: Date.now(),
        },
        getRequestStorage(new WebStorageAdapter()),
      )
      setResult(minted)
    } catch (cause) {
      const message =
        cause instanceof RequestLinkMintError
          ? "Enter a valid amount, or leave it blank for an any-amount link."
          : "The request link wasn't created — try again."
      setError(message)
      if (!(cause instanceof RequestLinkMintError)) {
        showReportableError(cause, "request-link:create", { message })
      }
    } finally {
      setBusy(false)
    }
  }

  const share = async () => {
    if (!result) return
    if (navigator.share) {
      try {
        await navigator.share({ title: "Payment request", url: result.url })
        return
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return
      }
    }
    await copy(result.url)
  }

  return (
    <div className="ww-flow">
      <ScreenNavBar
        title="Request money by paylink"
        onLeading={() => {
          if (result) setResult(undefined)
          else back()
        }}
      />

      {!result && (
        <>
          <Card radius={16} padding={16} style={{ marginTop: 24 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <Icon name="shield-check" size={22} color="var(--accent-cyan)" />
              <div>
                <div style={{ fontSize: 14, fontWeight: 600 }}>Private by default</div>
                <div style={{ color: "var(--text-secondary)", fontSize: 12, marginTop: 2 }}>
                  The request lives in the link. No funds move until someone pays you.
                </div>
              </div>
            </div>
          </Card>

          <div style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 16 }}>
            <TextField
              label="Amount (optional)"
              placeholder="Any amount"
              inputMode="decimal"
              autoFocus
              value={amount}
              onChange={setAmount}
              error={validAmount ? undefined : "Enter a valid amount or leave it blank."}
              onSubmit={() => ready && validAmount && validDays && void create()}
            />
            <AmountChipRow
              values={[10, 25, 50]}
              selectedValue={amount.trim() && validAmount ? parsedAmount : undefined}
              onSelect={(value) => setAmount(String(value))}
            />
            <TextField
              label="Note (optional)"
              placeholder="What's this for?"
              value={note}
              onChange={setNote}
            />
            <TextField
              label="Expires after"
              placeholder="7"
              inputMode="numeric"
              value={expirationDays}
              onChange={setExpirationDays}
              trailing={<span style={{ color: "var(--text-secondary)", fontSize: 13 }}>days</span>}
              error={validDays ? undefined : "Choose between 1 and 365 days."}
            />
            <div style={{ display: "flex", gap: 8 }}>
              {[7, 30].map((days) => (
                <button
                  key={days}
                  type="button"
                  className="zkm-btn-reset zkm-pressable"
                  style={{
                    flex: 1,
                    padding: "10px 14px",
                    borderRadius: "var(--radius-12)",
                    color: "var(--text-primary)",
                    background:
                      parsedDays === days ? "var(--gradient-brand)" : "var(--surface-card)",
                  }}
                  onClick={() => setExpirationDays(String(days))}
                >
                  {days} days
                </button>
              ))}
            </div>
            {error && <div style={{ color: "var(--accent-pink)", fontSize: 13 }}>{error}</div>}
            {claiming && (
              <div style={{ color: "var(--text-secondary)", fontSize: 13 }}>
                Request links become available once your @tag finishes registering.
              </div>
            )}
          </div>

          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton
              title={
                claiming ? "Tag still registering…" : ready ? "Create request link" : "Connecting…"
              }
              isLoading={busy}
              isDisabled={!ready || !validAmount || !validDays}
              onClick={() => void create()}
            />
          </div>
        </>
      )}

      {result && (
        <>
          <div style={{ textAlign: "center", padding: "36px 0 20px" }}>
            <DoubleCheckIcon size={40} />
            <h1 style={{ fontSize: 26, fontWeight: 700, margin: "16px 0 4px" }}>
              Request link created
            </h1>
            <div style={{ color: "var(--text-secondary)", fontSize: 14 }}>
              Share this link with anyone you want to request money from.
            </div>
          </div>

          <Card radius={20} padding={16} style={{ alignSelf: "center" }}>
            <div
              aria-label="Payment request QR code"
              style={{ width: 220, height: 220, borderRadius: 12, overflow: "hidden" }}
              dangerouslySetInnerHTML={{ __html: renderSVG(result.url) }}
            />
          </Card>

          <GlassRowCard style={{ marginTop: 16 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              <Icon name="link" size={18} color="var(--text-secondary)" />
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                  fontSize: 13,
                }}
              >
                {result.url}
              </span>
            </div>
          </GlassRowCard>

          <Card radius={16} padding={16} style={{ marginTop: 16 }}>
            <ConfirmationSheetDetailRow label="Amount" value={result.amountLabel} />
            {result.note && <ConfirmationSheetDetailRow label="Note" value={result.note} />}
            <ConfirmationSheetDetailRow label="Expires in" value={result.expiryLabel} />
          </Card>

          <div
            style={{
              marginTop: "auto",
              padding: "24px 0",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <PrimaryGradientButton title="Share link" onClick={() => void share()} />
            <PrimaryGradientButton
              title={copied ? "Copied!" : "Copy link"}
              buttonStyle="dark"
              onClick={() => void copy(result.url)}
            />
          </div>
        </>
      )}
    </div>
  )
}
