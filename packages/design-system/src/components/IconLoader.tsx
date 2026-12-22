import { useId } from "react"
import { Icon, type IconName } from "./Icon"

export interface IconLoaderProps {
  icon: IconName
  size?: number
  period?: number
}

export function IconLoader({ icon, size = 72, period = 1.4 }: IconLoaderProps) {
  const gradId = `zkm-icon-loader-grad-${useId().replace(/:/g, "")}`
  const stroke = size / 18
  const r = (size - stroke) / 2 - stroke / 2
  const circumference = 2 * Math.PI * r
  const disc = Math.round(size * (2 / 3))
  return (
    <span className="zkm-icon-loader" style={{ width: size, height: size }} aria-label="Loading">
      <svg className="zkm-icon-loader__track" width={size} height={size} aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} />
      </svg>
      <span
        className="zkm-spinner-icon zkm-icon-loader__arc"
        style={{ width: size, height: size, animationDuration: `${period}s` }}
      >
        <svg width={size} height={size} aria-hidden>
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
              <stop style={{ stopColor: "var(--purple-500)" }} />
              <stop offset="1" style={{ stopColor: "var(--blue-500)" }} />
            </linearGradient>
          </defs>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={`url(#${gradId})`}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${circumference * 0.375} ${circumference}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </svg>
      </span>
      <span className="zkm-icon-loader__disc" style={{ width: disc, height: disc }}>
        <Icon name={icon} size={Math.round(size / 3)} />
      </span>
    </span>
  )
}
