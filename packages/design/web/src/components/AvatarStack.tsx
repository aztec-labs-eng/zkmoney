import type { CSSProperties } from "react"
import { GradientInitialAvatar, type GradientInitialAvatarProps } from "./Avatars"

export interface AvatarStackProps {
  /** One avatar per name, in order; repeats are shown once. */
  names: readonly string[]
  /** Avatars shown before the rest are left out. Default 3. */
  max?: number
  /** Each avatar's diameter. Default 40. */
  size?: number
  /** "friend" (default) for saved contacts on indigo; "other" for anyone not saved, on grey. */
  tone?: GradientInitialAvatarProps["tone"]
}

/** Overlapping initial avatars, each cut clear of the next, as the people behind a group of requests. */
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
