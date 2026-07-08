import { webcrypto } from "node:crypto"

process.env.NODE_ENV = "test"

if (typeof globalThis.crypto === "undefined") {
  Object.defineProperty(globalThis, "crypto", {
    value: webcrypto,
    configurable: true,
  })
}
