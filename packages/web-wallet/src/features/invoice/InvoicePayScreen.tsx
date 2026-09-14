/**
 * `/invoice-pay#<fragment>` — an invoice handed over from the pay page.
 *
 * The page that read the invoice proved it and proved Bridge's transfer; it cannot sign, because it
 * holds no account. This screen is where the payer's own wallet takes over: it recomputes the
 * escrow's terms with this wallet as the payer, holds the served payout proof to them, shows who is
 * paid and how much, and only then funds and claims in one sponsored transaction.
 *
 * Nothing on screen is taken from the link on trust. The supplier's domain and the account are
 * hashed and held against the terms about to be funded, and the figure the escrow pulls is
 * recomputed from Bridge's own signed source amount — so a link that printed one supplier while
 * paying another is refused here rather than discovered afterwards.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import {
  decodeInvoicePayment,
  type InvoiceHandoffLink,
  type InvoicePaymentLink,
} from "@obsidion/sdk"
import { Card, PrimaryGradientButton, ScreenNavBar, Spinner } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { showReportableError } from "../../errors/errorModal"
import { useAsyncAction, useProvingOutcome } from "../../ui/hooks"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { StageProgress } from "./StageProgress"
import { usePaylinkDeps } from "../paylink/usePaylinkDeps"
import {
  assertSameNetwork,
  checkHandoffLocally,
  InvoiceLinkRefused,
  payInvoiceFromLink,
  readHandoff,
  resolveHandoff,
  type InvoicePayStage,
  type ServedHandoff,
} from "./invoicePayFlow"

const STAGES: { key: InvoicePayStage; label: string }[] = [
  { key: "checking", label: "Checking the proofs against the payment" },
  { key: "unlocking", label: "Unlock with your passkey" },
  { key: "building", label: "Deriving the escrow for this invoice" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

type Ready = { served: ServedHandoff; depositAddress: string; link: InvoiceHandoffLink }

type Phase =
  | { kind: "reading" }
  | { kind: "refused"; message: string }
  | { kind: "ready"; ready: Ready }
  | { kind: "paying"; ready: Ready }
  | { kind: "sent"; txHash: string; escrowAddress: string }

const accountLabel = (link: InvoicePaymentLink): string =>
  "iban" in link.show.destination
    ? link.show.destination.iban.replace(/(.{4})(?=.)/g, "$1 ")
    : `${link.show.destination.ukAccount.accountNumber}, sort code ${link.show.destination.ukAccount.sortCode}`

export function InvoicePayScreen() {
  const location = useLocation()
  const fragment = location.hash.replace(/^#/, "")
  return <InvoicePayment key={fragment} fragment={fragment} />
}

function InvoicePayment({ fragment }: { fragment: string }) {
  const navigate = useNavigate()
  const { obsidionAccount, accountExists, retryUnlock } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const { busy: signingIn, run: runSignIn } = useAsyncAction()
  const paying = useRef(false)
  const deps = usePaylinkDeps()

  const link = useMemo(() => {
    try {
      return decodeInvoicePayment(fragment)
    } catch {
      return null
    }
  }, [fragment])

  const [phase, setPhase] = useState<Phase>({ kind: "reading" })
  const [stage, setStage] = useState<InvoicePayStage>()
  const outcome = useProvingOutcome("invoice-pay")

  // Fetch the proofs and hold them to the link's terms before anything is offered to press.
  useEffect(() => {
    if (!link) return
    let cancelled = false
    ;(async () => {
      try {
        assertSameNetwork(link, getConfig())
        const served = await readHandoff(link)
        if (served.sent) {
          if (!cancelled) setPhase({ kind: "sent", ...served.sent })
          return
        }
        const resolved = await resolveHandoff(link, served)
        const depositAddress = await checkHandoffLocally(resolved, served)
        if (!cancelled)
          setPhase({ kind: "ready", ready: { served, depositAddress, link: resolved } })
      } catch (error) {
        if (cancelled) return
        const message =
          error instanceof Error ? error.message : "This payment link could not be checked."
        setPhase({ kind: "refused", message })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [link])

  if (!link) {
    return (
      <Shell>
        <Note>This payment link could not be read.</Note>
      </Shell>
    )
  }

  const signIn = () => {
    if (accountExists === false) {
      navigate("/enter", { state: { next: `/invoice-pay#${fragment}` } })
      return
    }
    void runSignIn(async () => {
      if (!obsidionWallet) throw new Error("the wallet is still starting")
      await getAuthService().unlock((msk, pubkeyHex) =>
        obsidionWallet.deriveAccountAddress(msk, pubkeyHex).then((address) => address.toString()),
      )
      await retryUnlock()
    }, "invoice:signin")
  }

  const pay = async (ready: Ready) => {
    if (!deps || paying.current) return
    paying.current = true
    setPhase({ kind: "paying", ready })
    setStage("checking")
    outcome.start("checking")
    const onStage = (next: InvoicePayStage) => {
      setStage(next)
      outcome.updateStage(next)
    }
    try {
      const sent = await payInvoiceFromLink({
        deps,
        link: ready.link,
        served: ready.served,
        onStage,
      })
      outcome.finish()
      setPhase({ kind: "sent", txHash: sent.txHash, escrowAddress: sent.escrowAddress })
    } catch (error) {
      outcome.finish()
      setPhase({ kind: "ready", ready })
      if (error instanceof InvoiceLinkRefused) setPhase({ kind: "refused", message: error.message })
      else showReportableError(error, "invoice:pay")
    } finally {
      paying.current = false
    }
  }

  return (
    <Shell>
      <Card style={{ marginTop: 16, padding: 16 }}>
        <div className="ww-paylink-summary">
          <span className="ww-paylink-summary__label">Pay {link.show.payeeDomain}</span>
          <span className="ww-paylink-summary__amount">
            {link.show.invoiced.currency} {link.show.invoiced.value}
          </span>
        </div>
        <Row label="Account">{accountLabel(link)}</Row>
        <Row label="Network">{link.network.name}</Row>
        {phase.kind === "ready" || phase.kind === "paying" ? (
          <Row label="Funds">
            {link.show.deposit.amount} {link.show.deposit.currency.toUpperCase()} on{" "}
            {link.show.deposit.chain}
          </Row>
        ) : null}
        {phase.kind === "sent" && <Row label="Escrow">{phase.escrowAddress}</Row>}
        {phase.kind === "sent" && <Row label="Transaction">{phase.txHash}</Row>}
      </Card>

      {phase.kind === "reading" && (
        <div style={{ display: "flex", justifyContent: "center", padding: "32px 0" }}>
          <Spinner />
        </div>
      )}

      {phase.kind === "refused" && <Note role="alert">{phase.message}</Note>}

      {phase.kind === "ready" && (
        <>
          <Note>
            Checked: the supplier, the account and the amount all match what the proofs say, and the
            escrow will hold exactly what Bridge asks to be sent.
          </Note>
          <PrimaryGradientButton
            title={
              !obsidionAccount
                ? "Continue with passkey"
                : deps
                ? "Pay this invoice"
                : "Preparing your wallet…"
            }
            isDisabled={
              (!obsidionAccount && accountExists === undefined) || (!!obsidionAccount && !deps)
            }
            isLoading={signingIn}
            onClick={!obsidionAccount ? signIn : () => void pay(phase.ready)}
          />
        </>
      )}

      {phase.kind === "paying" && (
        <div style={{ marginTop: 16 }}>
          <StageProgress stages={STAGES} activeKey={stage} />
        </div>
      )}

      {phase.kind === "sent" && (
        <Note>
          Sent. Bridge pays {link.show.payeeDomain} once the deposit lands; this page can be closed.
        </Note>
      )}
    </Shell>
  )
}

const Shell = ({ children }: { children: React.ReactNode }) => (
  <div className="ww-flow">
    <ScreenNavBar title="Pay invoice" />
    {children}
  </div>
)

const Note = ({ children, role }: { children: React.ReactNode; role?: string }) => (
  <Card style={{ marginTop: 16 }}>
    <div
      role={role}
      style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}
    >
      {children}
    </div>
  </Card>
)

const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div
    style={{
      display: "flex",
      justifyContent: "space-between",
      gap: 16,
      padding: "8px 0",
      fontSize: 13,
    }}
  >
    <span style={{ color: "var(--text-secondary)" }}>{label}</span>
    <span style={{ wordBreak: "break-all", textAlign: "right" }}>{children}</span>
  </div>
)
