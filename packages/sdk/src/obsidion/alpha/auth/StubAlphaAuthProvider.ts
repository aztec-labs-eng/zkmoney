import { Fr } from "@aztec-labs/aztec.js/fields"
import { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import type { AlphaAuthProvider } from "./AlphaAuthProvider.js"
import { MAX_WITNESS_LEN } from "../../../utils/constants.js"
import {
  type AlphaPasskeySet,
  alphaPasskeySet,
  lazyPasskeySet,
} from "../account/alphaPasskeySet.js"

export class StubAlphaAuthProvider implements AlphaAuthProvider {
  private readonly passkeySet = lazyPasskeySet(() => alphaPasskeySet(["00".repeat(64)]))

  async getPubkeys(): Promise<[Buffer, Buffer]> {
    return [Buffer.alloc(32), Buffer.alloc(32)]
  }

  getPasskeySet(): Promise<AlphaPasskeySet> {
    return this.passkeySet()
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    return new AuthWitness(messageHash, new Array(MAX_WITNESS_LEN).fill(Fr.ZERO))
  }
}
