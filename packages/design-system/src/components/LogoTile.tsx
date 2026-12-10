export interface LogoTileProps {
  /** The app's name. The tile shows its first letter when there is no logo. */
  name: string
  /** The app's logo, a square image that brings its own background. */
  src?: string
  /** Width and height. Default 32. */
  size?: number
}

/** An app's 8px-rounded square tile: its logo, or its initial on the bank tile's glass. */
export function LogoTile({ name, src, size = 32 }: LogoTileProps) {
  if (src) return <img className="zkm-logo-tile" src={src} alt="" width={size} height={size} />
  return (
    <span
      className="zkm-logo-tile zkm-glass-circle zkm-glass-circle--bright zkm-glass-circle--square"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.44) }}
      aria-hidden
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  )
}
