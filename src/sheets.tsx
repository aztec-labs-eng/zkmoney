import { AnimatePresence, motion, useAnimate } from 'motion/react'
import { useEffect, useState } from 'react'
import { FACE_ID_PATH, SandButton, TextButton } from './chrome.tsx'

const SHEET_SPRING = { type: 'spring', duration: 0.5, bounce: 0.12 } as const
const SHEET_OUT = { duration: 0.32, ease: [0.32, 0, 0.67, 0] } as const
const CHECK_PATH = 'M17 33.5l10 10L47 22'

export function Dim({ strength, onTap }: { strength: 'light' | 'strong'; onTap?: () => void }) {
  return (
    <motion.div
      className="dim"
      onClick={onTap}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, backgroundColor: strength === 'light' ? '#05040966' : '#05040980' }}
      exit={{ opacity: 0, transition: { duration: 0.3 } }}
      transition={{ duration: 0.35 }}
    />
  )
}

export function PasskeySheet({ onClose, onUse }: { onClose: () => void; onUse: () => void }) {
  const [verifying, setVerifying] = useState<'idle' | 'scanning' | 'done'>('idle')

  useEffect(() => {
    if (verifying === 'scanning') {
      const t = setTimeout(() => setVerifying('done'), 750)
      return () => clearTimeout(t)
    }
    if (verifying === 'done') {
      const t = setTimeout(onUse, 450)
      return () => clearTimeout(t)
    }
  }, [verifying, onUse])

  return (
    <motion.div
      className="ios-sheet"
      initial={{ y: '110%' }}
      animate={{ y: 0, transition: SHEET_SPRING }}
      exit={{ y: '110%', transition: SHEET_OUT }}
      role="dialog"
      aria-label="Sign In"
    >
      <div className="ios-sheet-top">
        <motion.button
          type="button"
          className="ios-close"
          aria-label="Close"
          onClick={onClose}
          whileTap={{ scale: 0.92, backgroundColor: '#E9E9EC' }}
          disabled={verifying !== 'idle'}
        >
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden>
            <path d="M4 4l12 12M16 4L4 16" fill="none" stroke="#1C1C1E" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </motion.button>
      </div>
      <div className="ios-glyph">
        <AnimatePresence initial={false} mode="popLayout">
          {verifying === 'done' ? (
            <motion.svg key="check" width="46" height="46" viewBox="0 0 64 64" aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
              <circle cx="32" cy="32" r="28" fill="none" stroke="#007AFF" strokeWidth="4" />
              <motion.path
                d={CHECK_PATH}
                fill="none"
                stroke="#007AFF"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 0.3, ease: 'easeOut' }}
              />
            </motion.svg>
          ) : (
            <motion.svg
              key="face"
              width="46"
              height="46"
              viewBox="0 0 64 64"
              aria-hidden
              exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.15 } }}
              animate={verifying === 'scanning' ? { scale: [1, 0.9, 1, 0.9, 1] } : { scale: 1 }}
              transition={{ duration: 0.75, ease: 'easeInOut' }}
            >
              <path d={FACE_ID_PATH} fill="none" stroke="#007AFF" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
            </motion.svg>
          )}
        </AnimatePresence>
      </div>
      <div className="ios-text">
        <div className="ios-title">Sign In</div>
        <div className="ios-body">Choose how you’d like to sign in to your “zk.money” account.</div>
      </div>
      <div className="ios-list">
        <div className="ios-row">
          <div className="ios-app-icon">
            <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
              <circle cx="8" cy="12" r="4" fill="none" stroke="#FFFFFF" strokeWidth="2.2" />
              <path d="M12 12h9M18 12v3M21 12v2" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
          </div>
          <div className="ios-row-text">
            <div className="ios-row-title">ana</div>
            <div className="ios-row-sub">Passkey</div>
          </div>
          <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
            <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#007AFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
      <motion.button
        type="button"
        className="ios-primary"
        onClick={() => verifying === 'idle' && setVerifying('scanning')}
        whileTap={{ scale: 0.98, opacity: 0.8 }}
      >
        Use Selected Passkey
      </motion.button>
      <motion.button type="button" className="ios-secondary" whileTap={{ scale: 0.98, opacity: 0.6 }}>
        More Options
      </motion.button>
    </motion.div>
  )
}

export function NoPasskeySheet({
  onTryAgain,
  onGetStarted,
  onDismiss,
}: {
  onTryAgain: () => void
  onGetStarted: () => void
  onDismiss: () => void
}) {
  return (
    <motion.div
      className="np-sheet"
      initial={{ y: '100%' }}
      animate={{ y: 0, transition: SHEET_SPRING }}
      exit={{ y: '100%', transition: SHEET_OUT }}
      drag="y"
      dragConstraints={{ top: 0, bottom: 0 }}
      dragElastic={{ top: 0.04, bottom: 0.7 }}
      onDragEnd={(_, info) => {
        if (info.offset.y > 110 || info.velocity.y > 600) onDismiss()
      }}
      role="dialog"
      aria-label="Can't find your passkey?"
    >
      <div className="np-grabber" />
      <div className="np-icon">
        <svg width="28" height="28" viewBox="0 0 24 24" aria-hidden>
          <circle cx="9" cy="8" r="4" fill="none" stroke="#7A6650" strokeWidth="1.8" />
          <path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5 1.3 0 2.5.3 3.5 1" fill="none" stroke="#7A6650" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="17.5" cy="14.5" r="2.5" fill="none" stroke="#7A6650" strokeWidth="1.8" />
          <path d="M17.5 17v4.5M17.5 19.5h1.8" fill="none" stroke="#7A6650" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </div>
      <div className="np-title">Can't find your passkey?</div>
      <div className="np-body">Check where you saved it when you created your account. Then try again.</div>
      <div className="np-card">
        <div className="np-row">
          <div className="np-row-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden>
              <path d="M7 18h10a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.2 9.1 4.5 4.5 0 0 0 7 18z" fill="none" stroke="#7A6650" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="np-row-text">
            <div className="np-row-title">iCloud Keychain</div>
            <div className="np-row-body">Sign in to this iPhone with the same Apple Account.</div>
          </div>
        </div>
        <div className="np-divider" />
        <div className="np-row">
          <div className="np-row-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden>
              <circle cx="8" cy="12" r="3.6" fill="none" stroke="#7A6650" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M11.6 12H21M18 12v3M21 12v2" fill="none" stroke="#7A6650" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="np-row-text">
            <div className="np-row-title">Chrome or a password manager</div>
            <div className="np-row-body">Turn it on in Settings &gt; General &gt; AutoFill &amp; Passwords.</div>
          </div>
        </div>
        <div className="np-divider" />
        <div className="np-row">
          <div className="np-row-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden>
              <rect x="7" y="3" width="10" height="18" rx="2.5" fill="none" stroke="#7A6650" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M11 18h2" fill="none" stroke="#7A6650" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="np-row-text">
            <div className="np-row-title">Another phone or tablet</div>
            <div className="np-row-body">Tap Try again, then More Options &gt; Scan QR Code.</div>
          </div>
        </div>
      </div>
      <div className="np-buttons">
        <SandButton size={17} onClick={onTryAgain}>
          Try again
        </SandButton>
        <div className="np-link-row">
          <TextButton className="login-text" onClick={onGetStarted}>
            New to zk.money? <b>Get started</b>
          </TextButton>
        </div>
      </div>
    </motion.div>
  )
}

export function FaceIdHud({ onDone }: { onDone: () => void }) {
  const [scope, animate] = useAnimate()
  const [done, setDone] = useState(false)

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      await animate('.hud-face', { scale: [1, 0.88, 1, 0.88, 1] }, { duration: 0.9, ease: 'easeInOut' })
      if (cancelled) return
      setDone(true)
      await new Promise((r) => setTimeout(r, 650))
      if (!cancelled) onDone()
    }
    run()
    return () => {
      cancelled = true
    }
  }, [animate, onDone])

  return (
    <motion.div
      ref={scope}
      className="hud"
      initial={{ opacity: 0, scale: 0.86 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.2 } }}
      transition={{ type: 'spring', duration: 0.35, bounce: 0.2 }}
      role="status"
      aria-label="Face ID"
    >
      <div className="hud-glyph">
        {done ? (
          <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden>
            <motion.path
              d={CHECK_PATH}
              fill="none"
              stroke="#1C1C1E"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.3, ease: 'easeOut' }}
            />
          </svg>
        ) : (
          <svg className="hud-face" width="64" height="64" viewBox="0 0 64 64" aria-hidden>
            <path d={FACE_ID_PATH} fill="none" stroke="#1C1C1E" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>
      <div className="hud-label">Face ID</div>
    </motion.div>
  )
}
