import { Plus } from "lucide-react"

interface NewPaymentButtonProps {
  onClick: () => void
}

export default function NewPaymentButton({ onClick }: NewPaymentButtonProps) {
  return (
    <div className="w-full px-6 pb-8 pt-4">
      <button
        onClick={onClick}
        className="bg-cta-gradient w-full rounded-full py-4 flex items-center justify-center gap-2"
      >
        <div className="flex items-center justify-center size-6 rounded-full bg-white/20">
          <Plus size={16} className="text-white" />
        </div>
        <span className="font-semibold text-[16px] text-white">
          New Payment
        </span>
      </button>
    </div>
  )
}
