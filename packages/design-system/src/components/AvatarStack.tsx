import type { CSSProperties } from "react"
import { GradientInitialAvatar, type GradientInitialAvatarProps } from "./Avatars"

export interface AvatarStackProps {
  names: readonly string[]
  max?: number
  size?: number
  tone?: GradientInitialAvatarProps["tone"]
}

export function AvatarStack({ names, max = 3, size = 40, tone }: AvatarStackProps) {
  return (
    <span
      className="zkm-avatar-stack"
      style={{ "--avatar-stack-size": `${size}px` } as CSSProperties}
      aria-hidden
    >
      {[...new Set(names)].slice(0, max).map((name) => (
        <GradientInitialAvatar key={name} name={name} size={size} tone={tone} />
      ))}
    </span>
  )
}
