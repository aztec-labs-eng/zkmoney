import type { CSSProperties, ReactNode } from "react"
import { DestructiveActionButton, PrimaryGradientButton } from "./Buttons"
import { GlassCircleButton } from "./GlassCircle"
import { GradientText } from "./GradientText"
import { Icon } from "./Icon"

export interface SheetDragHandleProps {
  opacity?: number
  className?: string
}

export function SheetDragHandle({ opacity = 0.3, className }: SheetDragHandleProps) {
  return <div className={["zkm-sheet-handle", className].filter(Boolean).join(" ")} style={{ opacity }} />
}

export interface SheetSurfaceProps {
  corners?: "all" | "top"
  children: ReactNode
  className?: string
  style?: CSSProperties
}

export function SheetSurface({ corners = "all", children, className, style }: SheetSurfaceProps) {
  return (
    <div
      className={["zkm-sheet-surface", className].filter(Boolean).join(" ")}
      style={{ borderRadius: corners === "top" ? "24px 24px 0 0" : 24, ...style }}
    >
      {children}
      <SheetDragHandle className="zkm-sheet-surface__handle" />
    </div>
  )
}

export interface ConfirmationSheetHeaderProps {
  title: string
  onClose?: () => void
}

export function ConfirmationSheetHeader({ title, onClose }: ConfirmationSheetHeaderProps) {
  return (
    <div className="zkm-confirm-sheet-header">
      {onClose && (
        <GlassCircleButton onClick={onClose} ariaLabel="Back" className="zkm-confirm-sheet-header__back">
          <Icon name="arrow-left" size={16} color="#fff" />
        </GlassCircleButton>
      )}
      <span className="zkm-confirm-sheet-header__title">{title}</span>
    </div>
  )
}

export interface ConfirmationSheetShellProps {
  title: string
  onClose?: () => void
  children: ReactNode
  primaryAction: ReactNode
  className?: string
}

export function ConfirmationSheetShell({ title, onClose, children, primaryAction, className }: ConfirmationSheetShellProps) {
  return (
    <div className={["zkm-confirm-sheet", className].filter(Boolean).join(" ")}>
      <SheetDragHandle opacity={0.35} className="zkm-confirm-sheet__handle" />
      <ConfirmationSheetHeader title={title} onClose={onClose} />
      <div className="zkm-confirm-sheet__content">{children}</div>
      {primaryAction}
    </div>
  )
}

export interface ConfirmationSheetSectionLabelProps {
  children: ReactNode
}

export function ConfirmationSheetSectionLabel({ children }: ConfirmationSheetSectionLabelProps) {
  return <div className="zkm-confirm-sheet-section-label">{children}</div>
}

export interface ConfirmationSheetPartyCardProps {
  name: string
  handle: string
  trailingText: string
  nameBadge?: string
  trailingColor?: string
  trailingSubtitle?: string
  avatar?: ReactNode
  className?: string
}

export function ConfirmationSheetPartyCard({
  name,
  handle,
  trailingText,
  nameBadge,
  trailingColor,
  trailingSubtitle,
  avatar,
  className,
}: ConfirmationSheetPartyCardProps) {
  return (
    <div className={["zkm-confirm-party-card", className].filter(Boolean).join(" ")}>
      {avatar}
      <span className="zkm-confirm-party-card__id">
        <span className="zkm-confirm-party-card__name-line">
          <GradientText size={16} weight={600} style={{ letterSpacing: 0.3 }}>
            {name}
          </GradientText>
          {nameBadge && <span className="zkm-confirm-party-card__badge">{nameBadge}</span>}
        </span>
        <span className="zkm-confirm-party-card__handle">{handle}</span>
      </span>
      <span className="zkm-row-spacer" />
      <span className="zkm-confirm-party-card__trailing">
        <span className="zkm-confirm-party-card__amount" style={trailingColor ? { color: trailingColor } : undefined}>
          {trailingText}
        </span>
        {trailingSubtitle && <span className="zkm-confirm-party-card__amount-sub">{trailingSubtitle}</span>}
      </span>
    </div>
  )
}

export interface ConfirmationSheetDetailRowProps {
  label: ReactNode
  value: ReactNode
}

export function ConfirmationSheetDetailRow({ label, value }: ConfirmationSheetDetailRowProps) {
  return (
    <div className="zkm-confirm-detail-row">
      <span className="zkm-confirm-detail-row__label">{label}</span>
      <span className="zkm-confirm-detail-row__value">{value}</span>
    </div>
  )
}

export type CancelConfirmFlow = "send" | "withdraw" | "paylinkCreate"

const FLOW_COPY: Record<CancelConfirmFlow, { title: string; confirmLabel: string; disclaimer: string }> = {
  send: {
    title: "Cancel payment?",
    confirmLabel: "Cancel payment",
    disclaimer: "Your payment may still go through. Cancellation needs a few seconds to prove first.",
  },
  withdraw: {
    title: "Cancel withdrawal?",
    confirmLabel: "Cancel withdrawal",
    disclaimer: "Your withdrawal may still mine. The L1 redeem won't be attempted if the cancel succeeds.",
  },
  paylinkCreate: {
    title: "Cancel paylink?",
    confirmLabel: "Cancel paylink",
    disclaimer: "The paylink may still be created. If the cancel succeeds, the link won't be valid.",
  },
}

export interface CancelConfirmSheetProps {
  estimatedFee: string
  flow?: CancelConfirmFlow
  onConfirm?: () => void
  onClose?: () => void
  className?: string
}

export function CancelConfirmSheet({ estimatedFee, flow = "send", onConfirm, onClose, className }: CancelConfirmSheetProps) {
  const copy = FLOW_COPY[flow]
  return (
    <div className={["zkm-cancel-sheet", className].filter(Boolean).join(" ")}>
      <SheetDragHandle className="zkm-cancel-sheet__handle" />
      <span className="zkm-cancel-sheet__title">{copy.title}</span>
      <span className="zkm-cancel-sheet__fee">Cancelling costs ~{estimatedFee} in fees.</span>
      <span className="zkm-cancel-sheet__disclaimer">{copy.disclaimer}</span>
      <span className="zkm-cancel-sheet__spacer" />
      <div className="zkm-cancel-sheet__actions">
        <DestructiveActionButton title={copy.confirmLabel} onClick={onConfirm} />
        <PrimaryGradientButton title="Keep waiting" buttonStyle="dark" onClick={onClose} />
      </div>
    </div>
  )
}
