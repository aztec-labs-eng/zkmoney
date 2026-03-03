import { useState } from "react"
import { Clock, ArrowUpRight, X, Share2, Trash2 } from "lucide-react"
import type { PaylinkRecord, PaylinkStatus } from "src/types"

const statusConfig: Record<
  PaylinkStatus,
  { iconBg: string; textColor: string; label: string; Icon: typeof Clock }
> = {
  pending: { iconBg: "bg-[#fef3c7]", textColor: "text-[#f8e083]", label: "Pending", Icon: Clock },
  claimed: {
    iconBg: "bg-[#d1fae5]",
    textColor: "text-[#56e79d]",
    label: "Claimed",
    Icon: ArrowUpRight,
  },
  expired: { iconBg: "bg-[#fee2e2]", textColor: "text-[#ff8484]", label: "Expired", Icon: X },
}

interface PaylinkCardProps {
  record: PaylinkRecord
  onShare?: (record: PaylinkRecord) => void
  onCancel?: (record: PaylinkRecord) => void
}

export default function PaylinkCard({ record, onShare, onCancel }: PaylinkCardProps) {
  const [expanded, setExpanded] = useState(false)
  const { iconBg, textColor, label, Icon } = statusConfig[record.status]

  const dateStr = new Date(record.createdAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  })

  const canExpand = record.status === "pending"

  return (
    <button
      type="button"
      onClick={() => canExpand && setExpanded(!expanded)}
      className="w-full bg-card-bg rounded-card p-4 flex flex-col gap-3 text-left"
    >
      {/* Compact row */}
      <div className="flex items-center gap-3 w-full">
        {/* Status icon */}
        <div className={`flex items-center justify-center size-10 rounded-full shrink-0 ${iconBg}`}>
          <Icon size={18} className={textColor} />
        </div>

        {/* URL + date */}
        <div className="flex flex-col min-w-0 flex-1">
          <span className="text-white text-[14px] font-medium truncate">{record.displayUrl}</span>
          <span className="text-secondary-text text-[12px]">{dateStr}</span>
        </div>

        {/* Amount + status */}
        <div className="flex flex-col items-end shrink-0">
          <span className="text-white text-[14px] font-semibold">
            {record.amount} {record.currency}
          </span>
          <span className={`text-[12px] font-medium ${textColor}`}>{label}</span>
        </div>
      </div>

      {/* Expanded actions (pending only) */}
      {expanded && (
        <div className="flex gap-3 pt-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onCancel?.(record)
            }}
            className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-pill bg-white/10 text-white text-[13px] font-medium"
          >
            <Trash2 size={14} />
            Cancel
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onShare?.(record)
            }}
            className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-pill bg-cta-gradient text-white text-[13px] font-medium"
          >
            <Share2 size={14} />
            Share
          </button>
        </div>
      )}
    </button>
  )
}
