import { useEffect, useState } from "react"
import {
  IOS_BROWSER_COPY,
  currentDevicePosture,
  currentUserAgentInfo,
  iosNonSafariBrowser,
} from "@obsidion/passkey-web"
import { Icon } from "@obsidion/web-ds"
import { useCopy } from "../../ui/hooks"

/**
 * Whether this is a phone in an iOS browser other than Safari, where the phone's own passkey cannot
 * answer. `undefined` until the browser has been read, so a screen can hold its prompt until it
 * knows; `false` on anything that is not such a phone.
 */
export function useIosNonSafari(): boolean | undefined {
  const [nonSafari, setNonSafari] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    if (currentDevicePosture() !== "phone") {
      setNonSafari(false)
      return
    }
    let live = true
    void currentUserAgentInfo().then((info) => {
      if (live) setNonSafari(iosNonSafariBrowser(info))
    })
    return () => {
      live = false
    }
  }, [])
  return nonSafari
}

/**
 * A warning, never a block, for an iOS browser other than Safari: the passkey on this phone cannot
 * answer there, so the browser would offer only the cross-device sheet. The page link is offered to
 * copy, since no browser on iOS can hand a page to Safari directly. `onContinue` adds a way to open
 * the prompt anyway, for a security key or another phone's passkey.
 */
export function IosBrowserNotice({ onContinue }: { onContinue?: () => void } = {}) {
  const nonSafari = useIosNonSafari()
  const { copied, copy } = useCopy()
  if (!nonSafari) return null
  return (
    <p className="ww-invite-modal-error" role="alert" data-testid="ios-browser-notice">
      <Icon name="alert-triangle" size={14} color="var(--accent-pink)" /> {IOS_BROWSER_COPY.message}{" "}
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-invite-pill"
        data-testid="ios-browser-copy-link"
        onClick={() => void copy(location.href)}
      >
        {copied ? IOS_BROWSER_COPY.copiedLabel : IOS_BROWSER_COPY.copyLabel}
      </button>
      {onContinue && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="ios-browser-continue"
          onClick={onContinue}
        >
          {IOS_BROWSER_COPY.continueLabel}
        </button>
      )}
    </p>
  )
}
