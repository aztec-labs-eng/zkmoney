import type { L2Account } from "../../domain"
import type { AccountsService } from "../types"
import { delay } from "./delay"
import { L2_ACCOUNTS } from "./fixtures/accounts"

export class MockAccountsService implements AccountsService {
  async list(): Promise<L2Account[]> {
    await delay(400, 150)
    return structuredClone(L2_ACCOUNTS)
  }
}
