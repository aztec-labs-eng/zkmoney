// Aggressive warning suppression for Metro/React Native
;(function () {
  "use strict"

  const patterns = [
    "Require cycle:",
    "require cycles are allowed",
    "circular dependency",
    "Require cycles are allowed, but can result in uninitialized values",
  ]

  const shouldSilence = (message) => {
    if (typeof message !== "string") {
      message = String(message)
    }
    return patterns.some((pattern) => message.includes(pattern))
  }

  // Store original console methods
  const originalMethods = {
    warn: console.warn,
    error: console.error,
    // log: console.log,
    info: console.info,
  }

  // Override all console methods
  //   ;["warn", "error", "log", "info"].forEach((method) => {
  ;["warn", "error", "info"].forEach((method) => {
    console[method] = function (...args) {
      const message = args.join(" ")
      if (shouldSilence(message)) {
        return // Silently ignore
      }
      originalMethods[method].apply(console, args)
    }
  })

  // Override global console if it exists
  if (typeof global !== "undefined" && global.console) {
    const globalOriginalMethods = {
      warn: global.console.warn,
      error: global.console.error,
      // log: global.console.log,
      info: global.console.info,
    }

    ;["warn", "error", "info"].forEach((method) => {
      global.console[method] = function (...args) {
        const message = args.join(" ")
        if (shouldSilence(message)) {
          return // Silently ignore
        }
        if (globalOriginalMethods[method]) {
          globalOriginalMethods[method].apply(global.console, args)
        }
      }
    })
  }

  // Override window console if it exists (for web)
  if (typeof window !== "undefined" && window.console) {
    const windowOriginalMethods = {
      warn: window.console.warn,
      error: window.console.error,
      log: window.console.log,
      info: window.console.info,
    }

    ;["warn", "error", "info"].forEach((method) => {
      window.console[method] = function (...args) {
        const message = args.join(" ")
        if (shouldSilence(message)) {
          return // Silently ignore
        }
        if (windowOriginalMethods[method]) {
          windowOriginalMethods[method].apply(window.console, args)
        }
      }
    })
  }

  // Try to override Metro's require system if possible
  if (typeof globalThis !== "undefined") {
    const originalRequire = globalThis.require
    if (originalRequire && originalRequire.metroRequire) {
      // This might be Metro's require - try to suppress its warnings
      const originalMetroRequire = originalRequire.metroRequire
      originalRequire.metroRequire = function (...args) {
        try {
          return originalMetroRequire.apply(this, args)
        } catch (e) {
          if (shouldSilence(String(e))) {
            return null // Suppress the error
          }
          throw e
        }
      }
    }
  }

  console.log("🔇 Circular dependency warnings have been silenced")
})()
