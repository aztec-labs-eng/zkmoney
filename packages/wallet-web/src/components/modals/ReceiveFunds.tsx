import { X } from "lucide-react"
import { useEffect } from "react"
import { CopyIconButton } from ".."
import { useAccountContext } from "src/contexts"

interface ReceiveFundsModalProps {
  opened: boolean
  onClose: () => void
}

export function ReceiveFunds(
  { opened, onClose }: ReceiveFundsModalProps = {
    opened: false,
    onClose: () => {},
  },
) {
  const { kernelAccount } = useAccountContext()

  useEffect(() => {
    if (!opened) return

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose()
      }
    }

    window.addEventListener("keydown", handleEscape)
    return () => window.removeEventListener("keydown", handleEscape)
  }, [opened, onClose])

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[400px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Receive Funds</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>
        <p className="mt-2 mb-4 text-gray-500 dark:text-gray-400">
          This is your account address. Deposit funds by copying the address below.
        </p>
        <div className="space-y-6">
          <div className="flex items-center justify-between p-3 bg-gray-100 dark:bg-gray-700 rounded-md">
            <p className="text-sm text-gray-600 dark:text-gray-300 whitespace-pre-wrap break-all">
              {kernelAccount && kernelAccount.getAddress().toString()}
            </p>
            <CopyIconButton text={kernelAccount?.getAddress().toString() ?? ""} size={5} />
          </div>
        </div>
      </div>
    </div>
  )
}
