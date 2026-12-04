export default {
  oldBrowser: {
    title: "Browser not supported",
    advice:
      "This browser is too old for zk.money. Update the browser or the operating system to the latest version.",
  },
  noSimd: {
    title: "Device not supported",
    advice:
      "WebAssembly SIMD is not available in this browser or on this device, and zk.money needs it. Use a different browser or device.",
  },
  missing: "Missing: {missing}",
} as const
