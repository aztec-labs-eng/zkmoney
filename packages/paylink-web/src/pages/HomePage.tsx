import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Send } from "lucide-react"
import { useAccount } from "wagmi"
import { useConnectModal } from "@rainbow-me/rainbowkit"
import AppShell from "src/components/layout/AppShell"
import TopNav from "src/components/layout/TopNav"
import EmptyState from "src/components/home/EmptyState"
import NewPaymentButton from "src/components/home/NewPaymentButton"
import PaylinkList from "src/components/home/PaylinkList"
import BottomSheet from "src/components/sheet/BottomSheet"
import ActionOption from "src/components/sheet/ActionOption"
import { usePaylinkHistory } from "src/hooks/usePaylinkHistory"
import type { PaylinkRecord } from "src/types"

export default function HomePage() {
  const [sheetOpen, setSheetOpen] = useState(false)
  const navigate = useNavigate()
  const { isConnected } = useAccount()
  const { openConnectModal } = useConnectModal()
  const { records, removeRecord } = usePaylinkHistory()

  const handleNewPayment = () => {
    if (isConnected) {
      setSheetOpen(true)
    } else {
      openConnectModal?.()
    }
  }

  const handleShare = async (record: PaylinkRecord) => {
    const shareData = { title: "Payment Link", url: record.paylinkUrl }
    try {
      if (navigator.share) {
        await navigator.share(shareData)
      } else {
        await navigator.clipboard.writeText(record.paylinkUrl)
      }
    } catch {
      // User cancelled share or clipboard failed — ignore
    }
  }

  const handleCancel = (record: PaylinkRecord) => {
    removeRecord(record.id)
  }

  const hasRecords = records.length > 0

  return (
    <AppShell>
      {hasRecords ? (
        <>
          <TopNav title="Payment Link" variant="home-list" onAction={handleNewPayment} />
          <PaylinkList records={records} onShare={handleShare} onCancel={handleCancel} />
        </>
      ) : (
        <>
          <TopNav title="Payment Link" />
          <EmptyState />
          <NewPaymentButton onClick={handleNewPayment} />
        </>
      )}

      <BottomSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Share a payment link"
      >
        <ActionOption
          icon={<Send size={20} className="text-white" />}
          label="Send funds"
          description="Send crypto via a shareable link"
          onClick={() => {
            setSheetOpen(false)
            navigate("/send")
          }}
        />
        <ActionOption
          icon={<Send size={20} className="text-white rotate-180" />}
          label="Request Funds"
          description="Coming soon"
          disabled
        />
      </BottomSheet>
    </AppShell>
  )
}
