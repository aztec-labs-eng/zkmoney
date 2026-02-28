import { useState } from "react"
import { useNavigate } from "react-router-dom"
import { Send } from "lucide-react"
import { useAccount } from "wagmi"
import { useConnectModal } from "@rainbow-me/rainbowkit"
import AppShell from "src/components/layout/AppShell"
import TopNav from "src/components/layout/TopNav"
import EmptyState from "src/components/home/EmptyState"
import NewPaymentButton from "src/components/home/NewPaymentButton"
import BottomSheet from "src/components/sheet/BottomSheet"
import ActionOption from "src/components/sheet/ActionOption"

export default function HomePage() {
  const [sheetOpen, setSheetOpen] = useState(false)
  const navigate = useNavigate()
  const { isConnected } = useAccount()
  const { openConnectModal } = useConnectModal()

  const handleNewPayment = () => {
    if (isConnected) {
      setSheetOpen(true)
    } else {
      openConnectModal?.()
    }
  }

  return (
    <AppShell>
      <TopNav title="Payment Link" />
      <EmptyState />
      <NewPaymentButton onClick={handleNewPayment} />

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
