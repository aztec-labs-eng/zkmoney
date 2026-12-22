import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Hex } from "viem"

export interface FakeEvent {
  salt: Fr
  resweepable?: boolean
  intentHash: Hex
}

export interface Claim {
  l2Token: string
  inboxIndex: bigint
  amount: bigint
  salt: string
}

const key = (a: { toString(): string }) => a.toString().toLowerCase()

export class FakeL2 {
  readonly claims: Claim[] = []
  readonly claimAnchors: number[] = []
  claimError: (index: bigint) => Error | undefined = () => undefined
  eventReads = 0
  anchor = 0
  syncs = 0
  private readonly events = new Map<string, FakeEvent[]>()
  private readonly messages = new Map<string, bigint>()
  private readonly spent = new Set<string>()
  private leaves = 0n

  emit(l2Token: string, recipient: AztecAddress, event: FakeEvent): void {
    const id = `${key(l2Token)}:${key(recipient)}`
    this.events.set(id, [...(this.events.get(id) ?? []), event])
  }

  settle(messageKey: Hex): void {
    this.messages.set(key(messageKey), this.leaves++)
  }

  spend(l2Token: string, messageKey: Hex): void {
    this.spent.add(`${key(l2Token)}:${key(messageKey)}`)
  }

  readConsumed = async (l2Token: AztecAddress, messageKeys: readonly Hex[]): Promise<boolean[]> =>
    messageKeys.map((messageKey) => this.spent.has(`${key(l2Token)}:${key(messageKey)}`))

  readonly wallet = {
    atAnchor: async <T>(read: () => Promise<T>, opts: { fresh?: boolean } = {}) => {
      if (opts.fresh) {
        this.syncs += 1
        this.anchor = this.block
      }
      return { value: await read(), anchorBlock: this.anchor }
    },
    getPrivateEvents: async (
      _metadata: unknown,
      filter: { contractAddress: AztecAddress; scopes: AztecAddress[] },
    ) => {
      this.eventReads += 1
      const events = this.events.get(`${key(filter.contractAddress)}:${key(filter.scopes[0]!)}`)
      return (events ?? []).map(({ salt, resweepable = true, intentHash }) => {
        const hash = BigInt(intentHash)
        return {
          event: {
            shared_secret_salt: salt.toBigInt(),
            resweepable,
            intent_hash_hi: hash >> 128n,
            intent_hash_lo: hash & ((1n << 128n) - 1n),
          },
        }
      })
    },
  }

  block = 30
  headError: Error | undefined

  readonly node = {
    getBlockNumber: async () => {
      if (this.headError) throw this.headError
      return this.block
    },
    getL1ToL2MessageIndex: async (hash: Fr) => this.messages.get(key(hash)),
    getBlockData: async () => ({
      header: { state: { l1ToL2MessageTree: { nextAvailableLeafIndex: Number(this.leaves) } } },
    }),
  }

  tokenService(l2Token: string) {
    return {
      getTokenContract: async () => undefined as never,
      storeSweptDeposit: async (args: {
        inboxIndex: bigint
        amount: bigint
        sharedSecretSalt: Fr
      }) => {
        const error = this.claimError(args.inboxIndex)
        if (error) throw error
        this.claims.push({
          l2Token,
          inboxIndex: args.inboxIndex,
          amount: args.amount,
          salt: args.sharedSecretSalt.toString(),
        })
        this.claimAnchors.push(this.anchor)
      },
    }
  }
}
