import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { HomeIndicator, StatusBar } from './chrome.tsx'
import { TIMING, type Overlay, type Scenario, type Screen } from './flow.ts'
import { HomePlaceholder, Locked, Opening, Splash, Welcome } from './screens.tsx'
import { Dim, FaceIdHud, NoPasskeySheet, PasskeySheet } from './sheets.tsx'

export function Prototype({ scenario, chrome }: { scenario: Scenario; chrome: boolean }) {
  const [screen, setScreen] = useState<Screen>('splash')
  const [overlay, setOverlay] = useState<Overlay>('none')
  const [passkeyFound, setPasskeyFound] = useState(scenario !== 'no-passkey')

  useEffect(() => {
    if (screen === 'splash') {
      const t = setTimeout(() => setScreen(scenario === 'returning' ? 'locked' : 'welcome'), TIMING.splash)
      return () => clearTimeout(t)
    }
    if (screen === 'opening') {
      const t = setTimeout(() => setScreen('home'), TIMING.opening)
      return () => clearTimeout(t)
    }
  }, [screen, scenario])

  const openWallet = useCallback(() => {
    setOverlay('none')
    setScreen('opening')
  }, [])
  const closeOverlay = useCallback(() => setOverlay('none'), [])

  const sheetOpen = overlay === 'passkey' || overlay === 'no-passkey'
  const openingTone = scenario === 'returning' ? 'light' : 'dark'
  const darkGround = screen === 'splash' || (screen === 'opening' && openingTone === 'dark')
  const statusTone = darkGround || screen === 'welcome' ? 'light' : 'dark'

  return (
    <>
      <AnimatePresence initial={false}>
        <motion.div
          key={screen}
          className="layer"
          initial={{ opacity: 0, zIndex: 1 }}
          animate={{ opacity: 1, zIndex: 1 }}
          exit={{ opacity: 1, zIndex: 0, transition: { duration: 0.5 } }}
          transition={{ duration: screen === 'welcome' ? 0.5 : 0.4, ease: 'easeOut' }}
        >
          {screen === 'splash' && <Splash />}
          {screen === 'welcome' && (
            <Welcome onGetStarted={openWallet} onLogIn={() => setOverlay(passkeyFound ? 'passkey' : 'no-passkey')} />
          )}
          {screen === 'locked' && (
            <Locked onUnlock={() => setOverlay('face-id')} onUsePasskey={() => setOverlay('passkey')} />
          )}
          {screen === 'opening' && <Opening tone={openingTone} />}
          {screen === 'home' && <HomePlaceholder />}
        </motion.div>
      </AnimatePresence>

      <div className="overlay-layer">
        <AnimatePresence>
          {sheetOpen && (
            <Dim
              key="dim"
              tone={overlay === 'passkey' ? 'shade' : 'frost'}
              onTap={overlay === 'no-passkey' ? closeOverlay : undefined}
            />
          )}
          {overlay === 'passkey' && <PasskeySheet key="passkey" onClose={closeOverlay} onUse={openWallet} />}
          {overlay === 'no-passkey' && (
            <NoPasskeySheet
              key="no-passkey"
              onDismiss={closeOverlay}
              onGetStarted={openWallet}
              onTryAgain={() => {
                setPasskeyFound(true)
                setOverlay('passkey')
              }}
            />
          )}
          {overlay === 'face-id' && <FaceIdHud key="face-id" onDone={openWallet} />}
        </AnimatePresence>
      </div>

      <div className="top-layer">
        {chrome && <StatusBar tone={statusTone} />}
        {chrome && <HomeIndicator tone={darkGround ? 'light' : 'dark'} />}
      </div>
    </>
  )
}
