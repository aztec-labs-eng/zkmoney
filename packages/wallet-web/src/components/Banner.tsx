// packages/wallet-web/src/components/Banner.tsx
import { AlertTriangle } from "lucide-react"

interface BannerProps {
  message: string
}

export function Banner({ message }: BannerProps) {
  return (
    <div className="bg-purple-100 dark:bg-blue-600/30 w-full py-2 flex justify-center items-center">
      <div className="flex items-center gap-2 max-w-4xl text-center">
        <AlertTriangle className="w-5 h-5 text-purple-600 dark:text-blue-400 flex-shrink-0" />
        <p className="text-sm text-purple-800 dark:text-blue-200">{message}</p>
      </div>
    </div>
  )
}