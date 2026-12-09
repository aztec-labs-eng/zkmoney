/** Can this browser run the XMTP client at all (a Worker, WASM and OPFS)? Fails closed. */
export function messagingCapability(): "ok" | "unsupported" {
  const ok =
    typeof Worker === "function" &&
    typeof WebAssembly === "object" &&
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.getDirectory === "function"
  return ok ? "ok" : "unsupported"
}
