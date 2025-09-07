// React Native polyfills for crypto and web APIs
import "react-native-get-random-values"
import "react-native-url-polyfill/auto"

// Type declaration for global object
declare const global: any

// Ensure global is available
if (typeof global === "undefined") {
  ;(globalThis as any).global = globalThis
}

// Add global crypto polyfill if needed
if (typeof global.crypto === "undefined") {
  global.crypto = require("react-native-get-random-values").getRandomValues as any
}

// Add Buffer global if needed
if (typeof global.Buffer === "undefined") {
  global.Buffer = require("buffer").Buffer
}

// Add process global if needed
if (typeof global.process === "undefined") {
  global.process = require("process")
}

// Performance polyfill for React Native
if (typeof global.performance === "undefined") {
  global.performance = {
    now: () => Date.now(),
  } as any
}

// Add setTimeout/setInterval globals if missing (shouldn't be needed but just in case)
if (typeof global.setTimeout === "undefined") {
  global.setTimeout = setTimeout
  global.clearTimeout = clearTimeout
  global.setInterval = setInterval
  global.clearInterval = clearInterval
}

// Add basic console if missing (shouldn't happen in RN but safety first)
if (typeof global.console === "undefined") {
  global.console = console
}
