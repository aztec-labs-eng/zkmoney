import type { CSSProperties, ReactNode } from "react"

export interface BackgroundProps {
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

export function AuroraBackground({ children, className, style }: BackgroundProps) {
  return (
    <div className={["zkm-bg zkm-bg--aurora", className].filter(Boolean).join(" ")} style={style}>
      <div className="zkm-bg__content">{children}</div>
    </div>
  )
}

export interface RadialPurpleBackgroundProps extends BackgroundProps {
  anchor?: "top" | "bottom"
}

export function RadialPurpleBackground({
  anchor = "top",
  children,
  className,
  style,
}: RadialPurpleBackgroundProps) {
  return (
    <div className={["zkm-bg", className].filter(Boolean).join(" ")} style={style}>
      <div className={`zkm-bg-radial-glow zkm-bg-radial-glow--${anchor}`} />
      <div className="zkm-bg__content">{children}</div>
    </div>
  )
}

export function PurpleBlueGradientBackground({ children, className, style }: BackgroundProps) {
  return (
    <div className={["zkm-bg", className].filter(Boolean).join(" ")} style={style}>
      <div className="zkm-bg-purpleblue__blob" />
      <div className="zkm-bg__content">{children}</div>
    </div>
  )
}

export function ProfileBackground({ children, className, style }: BackgroundProps) {
  return (
    <div className={["zkm-bg", className].filter(Boolean).join(" ")} style={style}>
      <div className="zkm-bg-profile__blob zkm-bg-profile__blob--cyan" />
      <div className="zkm-bg-profile__blob zkm-bg-profile__blob--indigo" />
      <div className="zkm-bg-profile__blob zkm-bg-profile__blob--purple" />
      <div className="zkm-bg__content">{children}</div>
    </div>
  )
}

export function ModalBackground({ children, className, style }: BackgroundProps) {
  return (
    <div className={["zkm-bg zkm-bg--modal", className].filter(Boolean).join(" ")} style={style}>
      <div className="zkm-bg__content">{children}</div>
    </div>
  )
}
