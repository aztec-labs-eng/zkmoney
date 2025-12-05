/**
 * Detects if the current environment is a browser (web) environment
 * @returns true if running in a browser, false otherwise (e.g., React Native)
 */
export const isBrowserEnvironment = (): boolean => {
  // Check if we're in a browser environment by checking for window and document
  // and ensuring we're not in a React Native environment
  return (
    typeof window !== "undefined" &&
    typeof document !== "undefined" &&
    typeof navigator !== "undefined" &&
    // React Native has a navigator but not a userAgent that includes browser-specific strings
    !/react-native/i.test(navigator.userAgent || "")
  )
}
