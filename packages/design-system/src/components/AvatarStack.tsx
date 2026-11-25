import { GradientInitialAvatar } from "./Avatars"

export interface AvatarStackProps {
  /** One avatar per name, in order; repeats are shown once. */
  names: readonly string[]
  /** Avatars shown before the rest are left out. Default 3. */
  max?: number
  /** Each avatar's diameter. Default 40. */
  size?: number
}

/** Overlapping gradient initial avatars, as the people behind a group of requests. */
export function AvatarStack({ names, max = 3, size = 40 }: AvatarStackProps) {
  return (
    <span className="zkm-avatar-stack" aria-hidden>
      {[...new Set(names)].slice(0, max).map((name) => (
        <GradientInitialAvatar key={name} name={name} size={size} />
      ))}
    </span>
  )
}
