import { useEffect } from "react"

interface BottomSheetProps {
  open: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
}

export default function BottomSheet({ open, onClose, title, children }: BottomSheetProps) {
  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden"
    } else {
      document.body.style.overflow = ""
    }
    return () => {
      document.body.style.overflow = ""
    }
  }, [open])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-end">
      <div className="absolute inset-0 bg-overlay animate-fade-in" onClick={onClose} />
      <div className="relative w-full bg-surface rounded-t-sheet shadow-sheet animate-slide-up pb-safe">
        <div className="flex flex-col gap-2 p-6">
          <div className="w-10 h-1 rounded-full bg-muted self-center mb-2" />
          <h2 className="text-white text-[18px] font-semibold">{title}</h2>
          {children}
        </div>
      </div>
    </div>
  )
}
