import type { ConnectedAccount } from "../../domain"
import type { ConnectService } from "../types"
import { delay } from "./delay"
import { makeAccount } from "./fixtures/account"

export class MockConnectService implements ConnectService {
  async connectWithPasskey(): Promise<ConnectedAccount> {
    await delay(1200)
    return makeAccount("passkey")
  }

  async importMasterSecret(payload: string): Promise<ConnectedAccount> {
    await delay(800)
    if (!payload.trim()) throw new Error("That doesn't look like a master secret")
    return makeAccount("master-secret")
  }
}
