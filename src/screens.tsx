import { motion } from 'motion/react'
import { CoinMark, FACE_ID_PATH, SandButton, Spinner, TextButton } from './chrome.tsx'

const rise = (delay: number) => ({
  initial: { opacity: 0, y: 14 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.6, delay, ease: [0.22, 1, 0.36, 1] as const },
})

export function Splash() {
  return (
    <div className="layer bg-light">
      <motion.div
        className="coin-mark"
        initial={{ opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
      >
        <CoinMark />
      </motion.div>
    </div>
  )
}

export function Welcome({ onGetStarted, onLogIn }: { onGetStarted: () => void; onLogIn: () => void }) {
  return (
    <div className="layer bg-dark">
      <div className="welcome-scene">
        <motion.div
          className="hero"
          initial={{ opacity: 0, scale: 1.04, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.9, delay: 0.1, ease: [0.22, 1, 0.36, 1] }}
        />
        <div className="clouds" />
      </div>
      <div className="welcome-bottom">
        <motion.div className="headline-wrap" {...rise(0.25)}>
          <div className="headline">
            Your money,
            <br />
            private by default.
          </div>
        </motion.div>
        <motion.div className="sand-slot" {...rise(0.35)}>
          <SandButton onClick={onGetStarted}>Get started</SandButton>
        </motion.div>
        <motion.div className="login-row" {...rise(0.42)}>
          <TextButton className="login-text" onClick={onLogIn}>
            Have an account? <b>Log in</b>
          </TextButton>
        </motion.div>
      </div>
    </div>
  )
}

export function Opening() {
  return (
    <div className="layer bg-light">
      <div className="coin-mark">
        <CoinMark />
      </div>
      <motion.div
        className="loading"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.15, ease: 'easeOut' }}
      >
        <Spinner />
        <div className="loading-text">Opening your wallet</div>
      </motion.div>
    </div>
  )
}

export function Locked({ onUnlock, onUsePasskey }: { onUnlock: () => void; onUsePasskey: () => void }) {
  return (
    <div className="layer bg-light">
      <TextButton className="logout" label="Log out">
        <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden>
          <path d="M14 4H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h7" fill="none" stroke="#1C1A18" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M11 12h9M17 8.5l3.5 3.5-3.5 3.5" fill="none" stroke="#1C1A18" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </TextButton>
      <motion.div className="account" {...rise(0.05)}>
        <div className="avatar">
          <div className="avatar-letter">A</div>
        </div>
        <div className="greeting">Welcome back, @ana</div>
      </motion.div>
      <motion.div className="locked-actions" {...rise(0.15)}>
        <SandButton wide={false} size={17} onClick={onUnlock}>
          <svg width="22" height="22" viewBox="0 0 64 64" aria-hidden>
            <path d={FACE_ID_PATH} fill="none" stroke="#FFFFFF" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>Unlock app</span>
        </SandButton>
        <TextButton className="use-passkey" onClick={onUsePasskey}>
          Use passkey instead
        </TextButton>
      </motion.div>
    </div>
  )
}

export function HomePlaceholder() {
  return (
    <div className="layer bg-light">
      <div className="placeholder">
        <div className="placeholder-tag">Placeholder</div>
        <div className="placeholder-title">Home</div>
        <div className="placeholder-body">Home isn't designed yet. This is where the flow ends for now.</div>
      </div>
    </div>
  )
}
