import type { CSSProperties, ReactNode } from "react"

export interface GradientTextProps {
  children: ReactNode
  gradient?: "brand" | "title"
  size?: number | string
  weight?: number
  family?: "display" | "body"
  className?: string
  style?: CSSProperties
}

export function GradientText({
  children,
  gradient = "title",
  size,
  weight,
  family,
  className,
  style,
}: GradientTextProps) {
  const isBrand = gradient === "brand"
  return (
    <span
      className={[
        "zkm-gradient-text",
        isBrand ? "zkm-gradient-text--brand" : "zkm-gradient-text--title",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        fontSize: size ?? (isBrand ? 12 : 20),
        fontWeight: weight ?? (isBrand ? 400 : 600),
        fontFamily:
          family === "body"
            ? "var(--font-body)"
            : family === "display"
            ? "var(--font-display)"
            : undefined,
        ...style,
      }}
    >
      {children}
    </span>
  )
}

export function TitleGradientText(props: Omit<GradientTextProps, "gradient">) {
  return <GradientText {...props} gradient="title" />
}
