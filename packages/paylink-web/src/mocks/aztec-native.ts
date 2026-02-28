// Browser stub for @aztec/native — all exports are Node.js NAPI bindings
// that should never actually be called in the browser PXE path.

const notAvailable = (name: string) => () => {
  throw new Error(`@aztec/native/${name} is not available in the browser`)
}

export const NativeWorldState = notAvailable("NativeWorldState")
export const NativeLMDBStore = notAvailable("NativeLMDBStore")
export class MsgpackChannel {
  constructor() {
    throw new Error("@aztec/native/MsgpackChannel is not available in the browser")
  }
}
export const avmSimulate = notAvailable("avmSimulate")
export const avmSimulateWithHintedDbs = notAvailable("avmSimulateWithHintedDbs")
export const createCancellationToken = notAvailable("createCancellationToken")
export const cancelSimulation = notAvailable("cancelSimulation")
