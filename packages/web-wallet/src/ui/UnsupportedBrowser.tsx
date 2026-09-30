import { useState } from "react"
import { takeHandoffFragment } from "../bridge/fragment"
import { WASM_SIMD } from "../browserSupport"

export function UnsupportedBrowser({ missing }: { missing: string[] }) {
  useState(takeHandoffFragment)
  const outdated = missing.some((feature) => feature !== WASM_SIMD)
  return (
    <div role="alert" style={{ padding: 24 }}>
      <h1>{outdated ? "Browser not supported" : "Device not supported"}</h1>
      {outdated && (
        <p>This browser is too old for zk.money. Update it, or update iOS to 17.4 or later.</p>
      )}
      {missing.includes(WASM_SIMD) && (
        <p>
          WebAssembly SIMD is not available in this browser or on this device, and zk.money needs
          it. Use a different browser or device.
        </p>
      )}
      <p>Missing: {missing.join(", ")}</p>
    </div>
  )
}
