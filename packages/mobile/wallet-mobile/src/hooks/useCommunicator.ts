import { LoadAssetsOptions } from "@obsidion/front-core"
import { ObsidionAccountWithSecretKey, TokenService } from "@obsidion/sdk"

export function useCommunicator(params: {
  account?: ObsidionAccountWithSecretKey | undefined
  accountExists?: boolean | undefined
  tokenService?: TokenService | null
  switchAccount?: (index: number) => Promise<void>
  loadAssets?: (options: LoadAssetsOptions) => Promise<void>
}) {
  // Mobile doesn't need bridge communication, so we return mock/undefined values
  return {
    obsidionRpcService: null,
    loadBridge: async () => {},
    getConnectionForRequest: () => undefined,
    handleSendResponseToHost: async () => false,
    getBridge: () => undefined,
  }
}
