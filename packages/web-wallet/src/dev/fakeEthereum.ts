import {
  createL1RpcHandler,
  DEMO_L1_ACCOUNT,
  type RpcHandler,
  type SipaPredictions,
} from "./fakeL1Rpc"

export interface FakeEthereumProvider {
  isDemo: true
  request: (args: { method: string; params?: readonly unknown[] }) => Promise<unknown>
  on: () => void
  removeListener: () => void
}

export function createFakeEthereum(handle: RpcHandler): FakeEthereumProvider {
  return {
    isDemo: true,
    request: ({ method, params }) => handle(method, params),
    on: () => {},
    removeListener: () => {},
  }
}

export function installFakeEthereum(
  chainId: number,
  now: () => number,
  predictions?: SipaPredictions,
): RpcHandler {
  const handle = createL1RpcHandler(chainId, now, predictions)
  Object.defineProperty(window, "ethereum", {
    value: createFakeEthereum(handle),
    configurable: true,
    writable: true,
  })
  console.info(`[demo] injected wallet ${DEMO_L1_ACCOUNT} on chain ${chainId}`)
  return handle
}
