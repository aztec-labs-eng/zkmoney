import { useState, useEffect, useCallback } from "react"
import { CredentialResponse } from "@react-oauth/google"

// TypeScript declarations for Google Identity Services
declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (config: any) => void
          prompt: (callback?: (notification: any) => void) => void
          cancel: () => void
          renderButton: (element: HTMLElement, options: any) => void
        }
      }
    }
  }
}

interface UseGoogleAuthProps {
  nonce: string | null
  onSuccess: (credentialResponse: CredentialResponse) => void
  clientId?: string
}

export const useGoogleAuth = ({ nonce, onSuccess, clientId }: UseGoogleAuthProps) => {
  // Google One Tap state management
  const [oneTapAvailable, setOneTapAvailable] = useState(true)
  const [oneTapBlocked, setOneTapBlocked] = useState(false)
  const [oneTapCooldown, setOneTapCooldown] = useState(false)

  const googleClientId =
    clientId ||
    import.meta.env.VITE_GOOGLE_CLIENT_ID ||
    "obsidion-wallet.apps.googleusercontent.com"

  // Initialize Google One Tap
  useEffect(() => {
    if (nonce && typeof window !== "undefined" && window.google) {
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: onSuccess,
        nonce: nonce,
        auto_select: false,
        cancel_on_tap_outside: false,
        // Enable FedCM for better compatibility
        use_fedcm_for_prompt: true,
        use_fedcm_for_button: true,
      })
    }
  }, [nonce, googleClientId, onSuccess])

  // Function to manually trigger One Tap
  const triggerOneTap = useCallback(() => {
    if (!oneTapAvailable || oneTapBlocked || oneTapCooldown) {
      console.log("One Tap not available due to previous dismissal or error")
      return false
    }

    if (window.google) {
      try {
        // Cancel any existing prompts first
        window.google.accounts.id.cancel()

        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: (response: CredentialResponse) => {
            setOneTapAvailable(true)
            setOneTapBlocked(false)
            setOneTapCooldown(false)
            onSuccess(response)
          },
          nonce: nonce,
          auto_select: false,
          cancel_on_tap_outside: false,
          // Enable FedCM
          use_fedcm_for_prompt: true,
          use_fedcm_for_button: true,
          moment_callback: (notification: any) => {
            if (notification.isNotDisplayed() || notification.isSkippedMoment()) {
              console.log("One Tap not displayed or skipped:", notification.getNotDisplayedReason())
              setOneTapBlocked(true)
              setOneTapAvailable(false)
            }
            if (notification.isDismissedMoment()) {
              console.log("One Tap dismissed by user")
              setOneTapCooldown(true)
              setOneTapAvailable(false)
              // Reset after 5 minutes (Google's typical cooldown)
              setTimeout(() => {
                setOneTapCooldown(false)
                setOneTapAvailable(true)
              }, 5 * 60 * 1000)
            }
          },
        })

        window.google.accounts.id.prompt((notification: any) => {
          if (notification.isNotDisplayed()) {
            console.log("Prompt not displayed:", notification.getNotDisplayedReason())
            setOneTapBlocked(true)
            setOneTapAvailable(false)
          }
        })
        return true
      } catch (error) {
        console.error("Error triggering One Tap:", error)
        setOneTapBlocked(true)
        setOneTapAvailable(false)
        return false
      }
    }
    return false
  }, [nonce, googleClientId, onSuccess, oneTapAvailable, oneTapBlocked, oneTapCooldown])

  // Function to render Google Sign-in Button as fallback
  const renderGoogleButton = useCallback(
    (containerId: string) => {
      if (window.google && nonce) {
        const buttonContainer = document.getElementById(containerId)
        if (buttonContainer) {
          window.google.accounts.id.renderButton(buttonContainer, {
            theme: "outline",
            size: "large",
            width: 240,
            type: "standard",
            text: "signin_with",
          })
        }
      }
    },
    [nonce],
  )

  // Reset states
  const resetStates = useCallback(() => {
    setOneTapAvailable(true)
    setOneTapBlocked(false)
    setOneTapCooldown(false)
  }, [])

  return {
    // State
    oneTapAvailable,
    oneTapBlocked,
    oneTapCooldown,
    isOneTapReady: !!(nonce && window.google),

    // Functions
    triggerOneTap,
    renderGoogleButton,
    resetStates,

    // Computed values
    shouldShowButton: oneTapBlocked || oneTapCooldown || !oneTapAvailable,
    shouldShowOneTap: oneTapAvailable && !oneTapBlocked && !oneTapCooldown,
  }
}
