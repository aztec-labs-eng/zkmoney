interface GradientButtonProps {
  children: React.ReactNode
  onClick?: () => void
  loading?: boolean
  disabled?: boolean
}

export default function GradientButton({ children, onClick, loading, disabled }: GradientButtonProps) {
  return (
    <button
      onClick={onClick}
      disabled={disabled || loading}
      className={`bg-cta-gradient w-full rounded-full py-4 px-14 flex items-center justify-center gap-2 transition-opacity ${
        disabled || loading ? "opacity-50 cursor-not-allowed" : ""
      }`}
    >
      {loading && (
        <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
        </svg>
      )}
      <span className="font-semibold text-[18px] text-white leading-6 text-center">
        {children}
      </span>
    </button>
  )
}
