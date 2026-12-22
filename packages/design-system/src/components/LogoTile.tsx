export interface LogoTileProps {
  name: string
  src?: string
  size?: number
}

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
