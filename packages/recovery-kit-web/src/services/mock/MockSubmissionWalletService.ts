import type { SubmissionWallet, SubmissionWalletService } from "../types"
import { delay } from "./delay"
import type { MockStore } from "./store"

const BOOTSTRAP: SubmissionWallet = {
  type: "bootstrap-eoa",
  address: "0x9f21c5a8d3b6e04f7a2c91d5b8e3f60a4c7d2b95",
}

export class MockSubmissionWalletService implements SubmissionWalletService {
  constructor(private store: MockStore) {}

  current(): SubmissionWallet {
    return this.store.submissionWallet
  }

  async useInjected(): Promise<void> {
    await delay(500)
    this.store.submissionWallet = {
      type: "injected",
      address: "0xab5c8e2f91d4b7a3c6e0f5d28b91a4c7e3f6d0b2",
    }
  }

  useBootstrap(): void {
    this.store.submissionWallet = BOOTSTRAP
  }
}
