import { ArrowLeft, X, Link2, Plus } from "lucide-react"
import { useNavigate } from "react-router-dom"
import { ConnectButton } from "@rainbow-me/rainbowkit"

interface TopNavProps {
  title: string
  showBack?: boolean
  showClose?: boolean
  onClose?: () => void
  variant?: "default" | "home-list"
  onAction?: () => void
}

export default function TopNav({
  title,
  showBack = false,
  showClose,
  onClose,
  variant = "default",
  onAction,
}: TopNavProps) {
  const navigate = useNavigate()

  if (variant === "home-list") {
    return (
      <div className="flex items-center justify-between px-4 py-3 w-full h-[66px]">
        <div className="flex items-center gap-2">
          <Link2 size={20} className="text-white" />
          <p className="font-semibold text-[18px] text-white tracking-[0.3px]">{title}</p>
        </div>
        <button
          onClick={onAction}
          className="flex items-center justify-center size-9 rounded-full bg-white/20"
        >
          <Plus size={18} className="text-white" />
        </button>
      </div>
    )
  }

  return (
    <div className="flex items-center justify-between px-4 py-3 w-full h-[66px]">
      <div className="flex items-center justify-center size-10">
        {showBack && (
          <button onClick={() => navigate(-1)} className="text-white">
            <ArrowLeft size={24} />
          </button>
        )}
      </div>
      <p className="font-semibold text-[18px] text-white tracking-[0.3px]">
        {title}
      </p>
      {showClose ? (
        <div className="flex items-center justify-center size-10">
          <button onClick={onClose} className="text-white">
            <X size={24} />
          </button>
        </div>
      ) : (
      <ConnectButton.Custom>
        {({ account, chain, openConnectModal, openAccountModal, mounted }) => {
          const ready = mounted
          const connected = ready && account?.address && chain

          return (
            <div
              className="flex items-center justify-center size-10"
              {...(!ready && {
                "aria-hidden": true,
                style: { opacity: 0, pointerEvents: "none" as const, userSelect: "none" as const },
              })}
            >
              {connected ? (
                <button
                  onClick={openAccountModal}
                  className="size-8 rounded-full bg-gradient-to-br from-purple-500 to-violet-700 flex items-center justify-center text-white text-xs font-medium"
                  title={account.displayName}
                >
                  {account.ensAvatar ? (
                    <img src={account.ensAvatar} alt="" className="size-8 rounded-full" />
                  ) : (
                    account.displayName.replace(/^0x/, "").slice(0, 2).toUpperCase()
                  )}
                </button>
              ) : (
                <button
                  onClick={openConnectModal}
                  className="px-3 py-1.5 rounded-full bg-white/10 text-white text-xs font-medium hover:bg-white/20 transition-colors"
                >
                  Connect
                </button>
              )}
            </div>
          )
        }}
      </ConnectButton.Custom>
      )}
    </div>
  )
}
