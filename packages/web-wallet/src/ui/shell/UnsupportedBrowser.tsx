import { WASM_SIMD } from "../../browserSupport"
import { fmt } from "../../lib/fmt"
import copy from "./UnsupportedBrowser.copy"

export function UnsupportedBrowser({ missing }: { missing: string[] }) {
  const { title, advice } = missing.every((feature) => feature === WASM_SIMD)
    ? copy.noSimd
    : copy.oldBrowser
  return (
    <div role="alert" style={{ padding: 24 }}>
      <h1>{title}</h1>
      <p>{advice}</p>
      <p>{fmt(copy.missing, { missing: missing.join(", ") })}</p>
    </div>
  )
}
