import { WalletError } from "../errors"
import { memoryStore, type ReadonlyStore } from "../store/store"

export const WALLET_PROMPT_STALL_MS = 30_000

export type WalletPromptToken = number

type OpenRequest = { token: WalletPromptToken; abandoned: boolean }

export interface WalletPrompt {
  readonly request: ReadonlyStore<OpenRequest | undefined>
  begin(): WalletPromptToken
  settle(token?: WalletPromptToken): void
  cancel(): void
  cancelled(token?: WalletPromptToken): boolean
  openElsewhere(): boolean
}

export function createWalletPrompt(): WalletPrompt {
  const request = memoryStore<OpenRequest | undefined>(undefined)
  let issued = 0
  return {
    request: request.readonly,
    begin() {
      if (request.get()) throw new WalletError("wallet.promptOpen")
      const token = ++issued
      request.set({ token, abandoned: false })
      return token
    },
    settle(token) {
      if (token !== undefined && request.get()?.token === token) request.set(undefined)
    },
    cancel() {
      const open = request.get()
      if (open) request.set({ ...open, abandoned: true })
    },
    cancelled(token) {
      const open = request.get()
      return token !== undefined && open?.token === token && open.abandoned
    },
    openElsewhere: () => request.get()?.abandoned === true,
  }
}
