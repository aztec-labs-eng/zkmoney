import { CheckCircle } from "lucide-react"

type CopyNotificationProps = {
  show: boolean
  message?: string
}

export function CopyNotification({ show, message = "Payment link copied to clipboard!" }: CopyNotificationProps) {
  if (!show) return null
  
  return (
    <div className="fixed bottom-4 right-4 bg-green-50 dark:bg-green-900/30 text-green-800 dark:text-green-200 px-4 py-3 rounded-lg shadow-lg border border-green-200 dark:border-green-800 flex items-center z-[9999] animate-fadeIn">
      <CheckCircle className="w-5 h-5 mr-2 text-green-600 dark:text-green-400" />
      <span>{message}</span>
    </div>
  )
} 