import { keyedService } from "../engine/runtime/service"
import { initNoirWasm, type NoirWasm } from "./noirProver"

export function pageNoirWasm(): NoirWasm {
  const wasm = keyedService("noirWasm", { retry: "manual" }, () => initNoirWasm())
  return () => wasm().ready()
}
