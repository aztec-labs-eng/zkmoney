import { motion } from 'motion/react'
import type { ReactNode } from 'react'

export function StatusBar({ tone }: { tone: 'light' | 'dark' }) {
  const ink = tone === 'light' ? '#FFFFFF' : '#000000'
  return (
    <div className="status-bar" style={{ color: ink }}>
      <div className="status-time">9:41</div>
      <div className="status-island" />
      <div className="status-icons">
        <svg width="18" height="12" viewBox="0 0 18 12" aria-hidden>
          <rect x="0" y="7.5" width="3" height="4.5" rx="1" fill="currentColor" />
          <rect x="5" y="5" width="3" height="7" rx="1" fill="currentColor" />
          <rect x="10" y="2.5" width="3" height="9.5" rx="1" fill="currentColor" />
          <rect x="15" y="0" width="3" height="12" rx="1" fill="currentColor" />
        </svg>
        <svg width="16" height="12" viewBox="0 0 16 12" aria-hidden>
          <path d="M1.2 4.4a9.8 9.8 0 0 1 13.6 0M3.6 6.9a6.4 6.4 0 0 1 8.8 0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          <path d="M8 11.6l2.4-2.5a3.4 3.4 0 0 0-4.8 0z" fill="currentColor" />
        </svg>
        <svg width="27" height="13" viewBox="0 0 27 13" aria-hidden>
          <rect x="0.5" y="0.5" width="23" height="12" rx="3.8" fill="none" stroke="currentColor" strokeOpacity="0.35" />
          <rect x="2" y="2" width="20" height="9" rx="2.5" fill="currentColor" />
          <path d="M25 4.5v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2z" fill="currentColor" fillOpacity="0.4" />
        </svg>
      </div>
    </div>
  )
}

export function HomeIndicator() {
  return <div className="home-indicator" />
}

export function CoinMark() {
  return (
    <svg width="72" height="72" viewBox="-16.5 0 334 334" aria-hidden>
      <defs>
        <linearGradient id="coin-mark-fill" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="301" y2="334">
          <stop offset="0" stopColor="#D8C8B4" />
          <stop offset="1" stopColor="#A8957C" />
        </linearGradient>
      </defs>
      <path
        fill="url(#coin-mark-fill)"
        d="M0 97A10 10 0 0 1 10 87L50 87A10 10 0 0 1 60 97L60 252A22 22 0 0 0 82 274L98 274A22 22 0 0 0 120 252L120 70A10 10 0 0 1 130 60L159 60A22 22 0 0 0 181 38L181 10A10 10 0 0 1 191 0L231 0A10 10 0 0 1 241 10L241 38A22 22 0 0 0 263 60L291 60A10 10 0 0 1 301 70L301 237A10 10 0 0 1 291 247L251 247A10 10 0 0 1 241 237L241 82A22 22 0 0 0 219 60L203 60A22 22 0 0 0 181 82L181 264A10 10 0 0 1 171 274L142 274A22 22 0 0 0 120 296L120 324A10 10 0 0 1 110 334L70 334A10 10 0 0 1 60 324L60 296A22 22 0 0 0 38 274L10 274A10 10 0 0 1 0 264ZM28 10A10 10 0 0 1 38 0L78 0A10 10 0 0 1 88 10L88 50A10 10 0 0 1 78 60L38 60A10 10 0 0 1 28 50ZM213 284A10 10 0 0 1 223 274L263 274A10 10 0 0 1 273 284L273 324A10 10 0 0 1 263 334L223 334A10 10 0 0 1 213 324Z"
      />
    </svg>
  )
}

export function Spinner() {
  return (
    <svg className="spinner" width="24" height="24" viewBox="0 0 22 22" aria-hidden>
      <circle cx="11" cy="11" r="9" fill="none" stroke="#1C1A1826" strokeWidth="2.2" />
      <path d="M11 2a9 9 0 0 1 9 9" fill="none" stroke="#1C1A18" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

export const FACE_ID_PATH =
  'M4 20V12a8 8 0 0 1 8-8h8M44 4h8a8 8 0 0 1 8 8v8M60 44v8a8 8 0 0 1-8 8h-8M20 60h-8a8 8 0 0 1-8-8v-8M22 23v6M42 23v6M33 23v12h-3M23 44c5 4.5 13 4.5 18 0'

export function SandButton({
  children,
  onClick,
  wide = true,
  size = 16,
  className = '',
}: {
  children: ReactNode
  onClick?: () => void
  wide?: boolean
  size?: 16 | 17
  className?: string
}) {
  return (
    <motion.button
      type="button"
      className={`sand ${wide ? 'sand-wide' : ''} ${className}`}
      onClick={onClick}
      whileTap={{ scale: 0.97 }}
      transition={{ type: 'spring', duration: 0.3, bounce: 0.3 }}
    >
      <span className={`sand-face ${wide ? '' : 'sand-face-hug'}`}>
        <span className={size === 16 ? 'sand-label' : 'sand-label sand-label-17'}>{children}</span>
      </span>
    </motion.button>
  )
}

/** The primary call to action, from the Welcome frame. */
export function PrimaryButton({ children, onClick }: { children: ReactNode; onClick?: () => void }) {
  return (
    <motion.button
      type="button"
      className="primary"
      onClick={onClick}
      whileTap={{ scale: 0.97 }}
      transition={{ type: 'spring', duration: 0.3, bounce: 0.3 }}
    >
      {children}
    </motion.button>
  )
}

export function TextButton({
  children,
  onClick,
  className = '',
  label,
}: {
  children: ReactNode
  onClick?: () => void
  className?: string
  label?: string
}) {
  return (
    <motion.button
      type="button"
      className={className}
      onClick={onClick}
      aria-label={label}
      whileTap={{ opacity: 0.45 }}
      transition={{ duration: 0.12 }}
    >
      {children}
    </motion.button>
  )
}
