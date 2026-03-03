import { useState, useEffect, useRef } from "react"
import { useAccount, useWriteContract, useWaitForTransactionReceipt } from "wagmi"
import { erc20Abi } from "viem"
import AppShell from "src/components/layout/AppShell"
import TopNav from "src/components/layout/TopNav"
import AmountCard from "src/components/send/AmountCard"
import ReferenceField from "src/components/send/ReferenceField"
import ProtectionToggle from "src/components/send/ProtectionToggle"
import ProtectionSettings from "src/components/send/ProtectionSettings"
import GradientButton from "src/components/send/GradientButton"
import PaymentProgress from "src/components/send/PaymentProgress"
import type { BindToType, ExpirationOption } from "src/types"
import { useCreatePaylink } from "src/hooks/useCreatePaylink"
import { usePaylinkHistory } from "src/hooks/usePaylinkHistory"
import { L1_TOKEN_ADDRESS } from "src/config/relayer"

export default function SendViaLinkPage() {
  const { isConnected } = useAccount()
  const [amount, setAmount] = useState("")
  const [reference, setReference] = useState("")
  const [protectionEnabled, setProtectionEnabled] = useState(true)
  const [bindTo, setBindTo] = useState<BindToType>("x-username")
  const [bindValue, setBindValue] = useState("")
  const [expiration, setExpiration] = useState<ExpirationOption>("7 days")

  const { state: paylinkState, startCreation, confirmTransfer, reset } = useCreatePaylink()
  const { addRecord } = usePaylinkHistory()
  const savedRef = useRef(false)

  const { writeContractAsync, isPending: isSendingTx, data: txHash } = useWriteContract()
  const { isLoading: isConfirmingTx } = useWaitForTransactionReceipt({ hash: txHash })

  const isCreating = paylinkState.step !== "idle"
  const isFormBusy = paylinkState.step === "setting-up"
  const isDone = paylinkState.step === "done"

  // Save to localStorage when paylink creation completes
  useEffect(() => {
    if (paylinkState.step !== "done" || !paylinkState.paylinkUrl || savedRef.current) return
    savedRef.current = true

    const url = paylinkState.paylinkUrl
    // Extract hash from the `d` query param for a short display URL
    let displayUrl = url
    try {
      const parsed = new URL(url)
      const hash = parsed.searchParams.get("d") ?? ""
      displayUrl = `${parsed.host}/claim?d=${hash.slice(0, 8)}...`
    } catch {
      // fallback: strip protocol
      displayUrl = url.replace(/^https?:\/\//, "")
    }

    // Compute expiration from form data
    const expirationDays: Record<string, number> = {
      "1 day": 1, "3 days": 3, "7 days": 7, "14 days": 14, "30 days": 30,
    }
    const days = expirationDays[expiration] ?? 7
    const expirationMs = Date.now() + days * 24 * 60 * 60 * 1000

    addRecord({
      id: crypto.randomUUID(),
      paylinkUrl: url,
      displayUrl,
      createdAt: Date.now(),
      amount,
      currency: "USDC",
      status: "pending",
      expiration: expirationMs,
    })
  }, [paylinkState.step, paylinkState.paylinkUrl, addRecord, amount, expiration])

  async function handleCreate() {
    if (!amount || parseFloat(amount) <= 0) return
    await startCreation(amount, {
      amount,
      currency: "USDC",
      reference,
      protectionEnabled,
      bindTo,
      bindValue,
      expiration,
    })
  }

  async function handleSendTokens() {
    if (!paylinkState.depositEOA || !paylinkState.amountRaw) return

    try {
      await writeContractAsync({
        address: L1_TOKEN_ADDRESS,
        abi: erc20Abi,
        functionName: "transfer",
        args: [paylinkState.depositEOA, paylinkState.amountRaw],
      })
      // After transfer confirmed, trigger sweep
      await confirmTransfer()
    } catch (err) {
      console.error("Token transfer failed:", err)
    }
  }

  function handleReset() {
    reset()
    setAmount("")
    savedRef.current = false
  }

  // Show progress UI once creation has started
  if (isCreating) {
    return (
      <AppShell>
        <TopNav
          title={isDone ? "Share Link" : "Send Via Link"}
          showBack={!isDone}
          showClose={isDone}
          onClose={handleReset}
        />
        <PaymentProgress
          state={paylinkState}
          onSendTokens={handleSendTokens}
          sendingTokens={isSendingTx || isConfirmingTx}
          onReset={handleReset}
        />
      </AppShell>
    )
  }

  return (
    <AppShell>
      <TopNav title="Send Via Link" showBack />
      <div className="flex flex-col gap-8 px-6 pt-6 pb-8 flex-1">
        <div className="flex flex-col gap-6">
          {/* Amount + Reference */}
          <div className="flex flex-col gap-3">
            <AmountCard
              amount={amount}
              onAmountChange={setAmount}
              currency="USDC"
              network="Ethereum"
            />
            <ReferenceField value={reference} onChange={setReference} />
          </div>

          {/* Divider */}
          <div className="w-full h-px bg-white/10" />

          {/* Protection */}
          <div className="flex flex-col gap-3">
            <ProtectionToggle
              enabled={protectionEnabled}
              onToggle={() => setProtectionEnabled(!protectionEnabled)}
            />
            {protectionEnabled && (
              <ProtectionSettings
                bindTo={bindTo}
                onBindToChange={setBindTo}
                bindValue={bindValue}
                onBindValueChange={setBindValue}
                expiration={expiration}
                onExpirationChange={setExpiration}
              />
            )}
          </div>
        </div>

        {/* CTA */}
        <div className="mt-auto">
          <GradientButton
            onClick={handleCreate}
            loading={isFormBusy}
            disabled={!isConnected || !amount || parseFloat(amount) <= 0}
          >
            Create Payment Link
          </GradientButton>
        </div>
      </div>
    </AppShell>
  )
}
