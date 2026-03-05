import { Info, ChevronDown } from "lucide-react"
import type { BindToType, ExpirationOption } from "src/types"

interface ProtectionSettingsProps {
  bindTo: BindToType
  onBindToChange: (value: BindToType) => void
  bindValue: string
  onBindValueChange: (value: string) => void
  expiration: ExpirationOption
  onExpirationChange: (value: ExpirationOption) => void
}

export default function ProtectionSettings({
  bindTo,
  onBindToChange,
  bindValue,
  onBindValueChange,
  expiration,
  onExpirationChange,
}: ProtectionSettingsProps) {
  const expirationOptions: ExpirationOption[] = ["1 day", "3 days", "7 days", "14 days", "30 days"]

  return (
    <div className="bg-card-bg rounded-card p-3 flex flex-col gap-3">
      {/* Bind Link to */}
      <div className="flex flex-col gap-2">
        <label className="text-secondary-text text-[12px] font-medium leading-[1.5]">
          Bind Link to
        </label>
        <div className="flex gap-2 overflow-x-auto">
          <button
            onClick={() => onBindToChange("x-username")}
            className={`shrink-0 rounded-pill px-6 py-3 text-[14px] font-bold text-white ${
              bindTo === "x-username"
                ? "bg-cta-gradient"
                : "border border-[#a000ff]"
            }`}
          >
            X username
          </button>
          <button
            onClick={() => onBindToChange("email")}
            className={`shrink-0 rounded-pill px-6 py-3 text-[14px] font-semibold text-white ${
              bindTo === "email"
                ? "bg-cta-gradient"
                : "border border-[#a000ff]"
            }`}
          >
            Email address
          </button>
        </div>
      </div>

      {/* Username / Email input */}
      <div className="flex flex-col gap-2">
        <label className="text-secondary-text text-[12px] font-medium leading-[1.5]">
          {bindTo === "x-username" ? "X Username" : "Email"}
        </label>
        <div className="bg-card-bg rounded-card p-3">
          <input
            type={bindTo === "email" ? "email" : "text"}
            value={bindValue}
            onChange={(e) => onBindValueChange(e.target.value)}
            placeholder={bindTo === "x-username" ? "@username" : "email@example.com"}
            className="w-full bg-transparent text-secondary-text text-[16px] font-medium outline-none placeholder:text-muted leading-[1.5]"
          />
        </div>
      </div>

      {/* Expiration */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1">
          <label className="text-secondary-text text-[12px] font-medium leading-[1.5]">
            Expiration Duration
          </label>
          <Info size={14} className="text-secondary-text" />
        </div>
        <div className="bg-card-bg rounded-card p-3">
          <div className="flex items-center justify-between py-1 relative">
            <select
              value={expiration}
              onChange={(e) => onExpirationChange(e.target.value as ExpirationOption)}
              className="w-full bg-transparent text-secondary-text text-[16px] font-medium outline-none appearance-none cursor-pointer leading-[1.5]"
            >
              {expirationOptions.map((opt) => (
                <option key={opt} value={opt} className="bg-surface text-white">
                  Expire in {opt}
                </option>
              ))}
            </select>
            <ChevronDown size={16} className="text-secondary-text absolute right-0 pointer-events-none" />
          </div>
        </div>
      </div>
    </div>
  )
}
