import { useState } from "react"
import { Callout, ChoiceCardGroup, Modal, PrimaryGradientButton } from "@obsidion/web-ds"
import { useNavigate } from "react-router-dom"

const DESTINATIONS: Record<string, { path: string; label: string }> = {
  deposit: { path: "/deposits", label: "Deposits" },
  withdrawal: { path: "/withdrawals", label: "Withdrawals" },
  balance: { path: "/balances", label: "Balances" },
  paylink: { path: "/paylinks", label: "Paylinks" },
}

const RECOMMENDATION: Record<string, Record<string, string>> = {
  deposit: {
    before:
      "Look in Deposits. Money that reached your deposit address but never arrived can usually be recovered straight back to L1, or swept forward.",
    after:
      "Look in Deposits. After a freeze, stuck deposits switch to refund flows: a proof built in your browser plus a TEE co-signature, settled on L1.",
  },
  withdrawal: {
    before:
      "Look in Withdrawals. A withdrawal that burned on L2 but never completed just needs its finalization submitted on L1.",
    after:
      "Look in Withdrawals. Burns made after the freeze checkpoint are void; the kit routes them to the frozen-balance refund instead.",
  },
  balance: {
    before:
      "Look in Balances. If the wallet app or its services are down, you can still list your notes here and withdraw them to L1.",
    after:
      "Look in Balances. Frozen notes are refunded in capped batches, reconciled against L1 truth before anything is submitted.",
  },
  paylink: {
    before:
      "Look in Paylinks. Paste the link itself: whether it was claimed is a single instant check, then claim or refund from there.",
    after:
      "Look in Paylinks. Paste the link to check its status; creator refunds keep working from the freeze checkpoint.",
  },
}

/** Three quick questions routing an anxious arrival to the right tab without a full scan. */
export function WhatWentWrongWizard({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const [what, setWhat] = useState<string | null>(null)
  const [when, setWhen] = useState<string | null>(null)
  const [step, setStep] = useState(0)

  const close = () => {
    setStep(0)
    setWhat(null)
    setWhen(null)
    onClose()
  }

  const go = () => {
    if (!what) return
    navigate(DESTINATIONS[what].path)
    close()
  }

  return (
    <Modal open={open} onClose={close} title="What went wrong?" width={520}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {step === 0 && (
          <>
            <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
              A couple of questions and we'll point you at the right place.
            </span>
            <ChoiceCardGroup
              value={what}
              onChange={setWhat}
              options={[
                {
                  value: "deposit",
                  title: "I sent money in and it never arrived",
                  icon: "tray-deposit",
                },
                {
                  value: "withdrawal",
                  title: "I sent money out and it never completed",
                  icon: "tray-withdraw",
                },
                {
                  value: "balance",
                  title: "My balance is unreachable or frozen",
                  icon: "wallet",
                },
                { value: "paylink", title: "A payment link is stuck", icon: "link" },
              ]}
            />
            <PrimaryGradientButton title="Next" isDisabled={!what} onClick={() => setStep(1)} />
          </>
        )}
        {step === 1 && (
          <>
            <ChoiceCardGroup
              value={when}
              onChange={setWhen}
              options={[
                {
                  value: "before",
                  title: "The network is running normally",
                  description: "Or you're not sure",
                },
                {
                  value: "after",
                  title: "It happened around a freeze or shutdown",
                  description: "The version involved is frozen or archived",
                },
              ]}
            />
            <PrimaryGradientButton title="Next" isDisabled={!when} onClick={() => setStep(2)} />
          </>
        )}
        {step === 2 && what && when && (
          <>
            <Callout tone="info" title={`Head to ${DESTINATIONS[what].label}`}>
              {RECOMMENDATION[what][when]}
            </Callout>
            <PrimaryGradientButton title={`Go to ${DESTINATIONS[what].label}`} onClick={go} />
          </>
        )}
      </div>
    </Modal>
  )
}
