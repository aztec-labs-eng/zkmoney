import { useRef } from "react"
import { Lock } from "lucide-react"

interface AmountCardProps {
  amount: string
  onAmountChange: (value: string) => void
  currency: string
  network: string
}

const EthIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M6 0L2.5 6.1L6 8.3L9.5 6.1L6 0Z" fill="white" fillOpacity="0.8"/>
    <path d="M2.5 6.8L6 12L9.5 6.8L6 9L2.5 6.8Z" fill="white"/>
  </svg>
)

const UsdcIcon = () => (
  <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
    <circle cx="10" cy="10" r="10" fill="#2775CA"/>
    <path d="M12.5 11.5C12.5 10.1 11.6 9.6 9.8 9.4C8.5 9.2 8.2 8.8 8.2 8.2C8.2 7.6 8.6 7.2 9.5 7.2C10.3 7.2 10.7 7.5 10.9 8.1C10.95 8.25 11.1 8.35 11.25 8.35H11.85C12.05 8.35 12.2 8.2 12.2 8C12.05 7.1 11.35 6.4 10.35 6.25V5.5C10.35 5.3 10.2 5.15 9.95 5.1H9.45C9.25 5.1 9.1 5.25 9.05 5.5V6.2C7.95 6.35 7.25 7.1 7.25 8.1C7.25 9.4 8.1 9.95 9.9 10.15C11.1 10.4 11.5 10.7 11.5 11.4C11.5 12.1 10.9 12.6 10.05 12.6C8.9 12.6 8.55 12.1 8.4 11.5C8.35 11.35 8.2 11.25 8.05 11.25H7.4C7.2 11.25 7.05 11.4 7.05 11.6C7.2 12.65 7.9 13.35 9.1 13.55V14.3C9.1 14.5 9.25 14.65 9.5 14.7H10C10.2 14.7 10.35 14.55 10.4 14.3V13.55C11.5 13.35 12.5 12.6 12.5 11.5Z" fill="white"/>
  </svg>
)

export default function AmountCard({ amount, onAmountChange, currency, network }: AmountCardProps) {
  const inputRef = useRef<HTMLInputElement>(null)

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/[^0-9.]/g, "")
    // Allow only one decimal point
    const parts = raw.split(".")
    const sanitized = parts.length > 2 ? parts[0] + "." + parts.slice(1).join("") : raw
    onAmountChange(sanitized)
  }

  // Display value: show placeholder when empty, otherwise format with $
  const displayValue = amount ? `$${amount}` : ""

  return (
    <div className="bg-card-gradient-border rounded-card p-px w-full">
      <div className="flex gap-1 items-center justify-center pt-1.5 pb-1 px-4">
        <EthIcon />
        <span className="text-white text-[12px] font-bold">{network}</span>
      </div>
      <div className="bg-surface-inner rounded-card p-[18px] w-full">
        <div className="flex items-start justify-between">
          <div
            className="flex gap-2.5 items-end cursor-text flex-1 min-w-0"
            onClick={() => inputRef.current?.focus()}
          >
            <input
              ref={inputRef}
              type="text"
              inputMode="decimal"
              value={displayValue}
              onChange={handleChange}
              placeholder="$0"
              className="text-white text-[48px] font-semibold leading-none bg-transparent outline-none w-full min-w-0 placeholder:text-white/30"
            />
            <div className="flex gap-1 items-center pb-2 shrink-0">
              <span className="text-white text-[14px] font-medium tracking-tight">
                {currency}
              </span>
              <Lock size={16} className="text-white" />
            </div>
          </div>
          <div className="flex gap-1 items-center shrink-0 ml-2">
            <UsdcIcon />
            <span className="text-secondary-text text-[14px] font-medium tracking-tight">
              {currency}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
