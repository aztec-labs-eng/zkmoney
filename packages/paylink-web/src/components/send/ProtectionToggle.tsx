interface ProtectionToggleProps {
  enabled: boolean
  onToggle: () => void
}

export default function ProtectionToggle({ enabled, onToggle }: ProtectionToggleProps) {
  return (
    <div className="bg-card-bg rounded-card p-3">
      <div className="flex items-center justify-between py-1">
        <span className="text-white text-[14px] font-medium">
          Protect this payment
        </span>
        <button
          onClick={onToggle}
          className={`relative w-16 h-7 rounded-full transition-colors ${
            enabled ? "bg-toggle-gradient" : "bg-muted"
          }`}
        >
          <div
            className={`absolute top-[2px] h-6 rounded-full bg-white transition-all ${
              enabled ? "left-[2px] w-[39px]" : "left-[2px] w-[24px]"
            }`}
          />
        </button>
      </div>
    </div>
  )
}
