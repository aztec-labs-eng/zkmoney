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

export function HomeIndicator({ tone }: { tone: 'light' | 'dark' }) {
  return <div className="home-indicator" style={{ backgroundColor: tone === 'light' ? '#FFFFFF' : '#000000' }} />
}

export function Spinner({ tone }: { tone: 'light' | 'dark' }) {
  const ink = tone === 'light' ? '#FFFFFF' : '#1C1A18'
  return (
    <svg className="spinner" width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <circle cx="11" cy="11" r="9" fill="none" stroke={tone === 'light' ? '#FFFFFF33' : '#1C1A181F'} strokeWidth="2.2" />
      <path d="M11 2a9 9 0 0 1 9 9" fill="none" stroke={ink} strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

export const FACE_ID_PATH =
  'M4 20V12a8 8 0 0 1 8-8h8M44 4h8a8 8 0 0 1 8 8v8M60 44v8a8 8 0 0 1-8 8h-8M20 60h-8a8 8 0 0 1-8-8v-8M22 23v6M42 23v6M33 23v12h-3M23 44c5 4.5 13 4.5 18 0'

/** The primary call to action, from the Paper frames: purple gradient pill, full width or hugging its label. */
export function PrimaryButton({
  children,
  onClick,
  hug = false,
}: {
  children: ReactNode
  onClick?: () => void
  hug?: boolean
}) {
  return (
    <motion.button
      type="button"
      className={hug ? 'primary primary-hug' : 'primary'}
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
