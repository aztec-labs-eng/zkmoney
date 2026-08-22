import { Icon } from "./Icon"

export type TxRaceFlow = "send" | "withdraw" | "paylinkCreate"

export type TxRaceVariant =
  | "cancelledLocal"
  | "minedAsReplacement"
  | "minedAsOriginal"
  | "alreadyMinedSkip"
  | "bothFailed"
  | "submitRejected"
  | "nullifierConflict"
  | "originalExpired"
  | "stillPending"

const FLOW_NOUN: Record<TxRaceFlow, { cancelled: string; wentThrough: string; already: string }> = {
  send: {
    cancelled: "Payment cancelled",
    wentThrough: "Payment went through. Cancellation didn't make it in time.",
    already: "Payment was already sent.",
  },
  withdraw: {
    cancelled: "Withdrawal cancelled",
    wentThrough: "Withdrawal went through. Cancellation didn't make it in time.",
    already: "Withdrawal was already submitted.",
  },
  paylinkCreate: {
    cancelled: "Paylink cancelled",
    wentThrough: "Paylink was created. Cancellation didn't make it in time.",
    already: "Paylink was already created.",
  },
}

interface VariantConfig {
  icon: string
  tint: string
  message: (flow: TxRaceFlow) => string
  link?: { label: string; color: string }
}

const VARIANTS: Record<TxRaceVariant, VariantConfig> = {
  cancelledLocal: {
    icon: "check-circle",
    tint: "#56E79D",
    message: () => "Cancelling… your inputs are kept",
  },
  minedAsReplacement: {
    icon: "check-seal",
    tint: "#56E79D",
    message: (f) => FLOW_NOUN[f].cancelled,
  },
  minedAsOriginal: {
    icon: "alert-circle",
    tint: "#F5A524",
    message: (f) => FLOW_NOUN[f].wentThrough,
    link: { label: "View tx", color: "#F5A524" },
  },
  alreadyMinedSkip: {
    icon: "info-circle",
    tint: "#F5A524",
    message: (f) => FLOW_NOUN[f].already,
  },
  bothFailed: {
    icon: "alert-octagon",
    tint: "#FE708B",
    message: () => "Something went wrong. Neither your payment nor the cancellation completed. No funds were moved.",
    link: { label: "View details", color: "#FE708B" },
  },
  submitRejected: {
    icon: "alert-triangle",
    tint: "#F5A524",
    message: () => "Cancellation couldn't be submitted (network error). The payment may still go through.",
    link: { label: "Retry", color: "#F5A524" },
  },
  nullifierConflict: {
    icon: "hourglass",
    tint: "#7AA8C7",
    message: () => "Cancellation conflicted with another tx. Checking outcome…",
  },
  originalExpired: {
    icon: "x-octagon",
    tint: "#FE708B",
    message: () => "This payment expired before it could be processed. No funds moved.",
  },
  stillPending: {
    icon: "clock",
    tint: "#BFC2D7",
    message: () => "Still pending — check Activity later",
  },
}

export interface TxRaceTerminalPillProps {
  variant: TxRaceVariant
  flow?: TxRaceFlow
  /** Custom message override. */
  message?: string
  /** Shows the variant's trailing link when provided. */
  onLinkClick?: () => void
  className?: string
}

/** Terminal-state banner for a cancellation race — tinted panel with icon, message, optional underlined link. */
export function TxRaceTerminalPill({ variant, flow = "send", message, onLinkClick, className }: TxRaceTerminalPillProps) {
  const cfg = VARIANTS[variant]
  return (
    <div
      className={["zkm-tx-race", className].filter(Boolean).join(" ")}
      style={{ background: `color-mix(in srgb, ${cfg.tint} 15%, transparent)` }}
    >
      <Icon name={cfg.icon} size={18} color={cfg.tint} />
      <div className="zkm-tx-race__body">
        <span className="zkm-tx-race__message">{message ?? cfg.message(flow)}</span>
        {cfg.link && onLinkClick && (
          <button
            type="button"
            className="zkm-btn-reset zkm-tx-race__link"
            style={{ color: cfg.link.color }}
            onClick={onLinkClick}
          >
            {cfg.link.label}
          </button>
        )}
      </div>
    </div>
  )
}
