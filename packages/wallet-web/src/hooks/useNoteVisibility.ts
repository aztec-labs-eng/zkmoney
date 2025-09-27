import { useState, useEffect } from "react"

// This hook contains browser-specific logic w/ document api for handling note visibility.

export const useNoteVisibility = () => {
  const [isVisible, setIsVisible] = useState(true)
  const [shouldRefetch, setShouldRefetch] = useState(false)

  useEffect(() => {
    const handleVisibilityChange = () => {
      const isTabVisible = document.visibilityState === "visible"
      setIsVisible(isTabVisible)
      if (isTabVisible) {
        setShouldRefetch(true)
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setIsVisible(true)
          setShouldRefetch(true)
        } else {
          setIsVisible(false)
        }
      },
      { threshold: 0.1 },
    )

    const element = document.querySelector("#note-discovery-container")
    if (element) {
      observer.observe(element)
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      observer.disconnect()
    }
  }, [])

  const resetRefetchFlag = () => {
    setShouldRefetch(false)
  }

  return {
    isVisible,
    shouldRefetch,
    resetRefetchFlag,
  }
}
