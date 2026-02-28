interface ActionOptionProps {
  icon: React.ReactNode
  label: string
  description?: string
  disabled?: boolean
  onClick?: () => void
}

export default function ActionOption({ icon, label, description, disabled = false, onClick }: ActionOptionProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-full flex items-center gap-3 p-3 rounded-card transition-colors ${
        disabled
          ? "opacity-40 cursor-not-allowed"
          : "hover:bg-card-bg active:bg-card-bg"
      }`}
    >
      <div className="flex items-center justify-center size-10 rounded-full bg-icon-bg shrink-0">
        {icon}
      </div>
      <div className="flex flex-col items-start text-left">
        <span className="text-white text-[16px] font-medium">{label}</span>
        {description && (
          <span className="text-secondary-text text-[12px]">{description}</span>
        )}
      </div>
    </button>
  )
}
