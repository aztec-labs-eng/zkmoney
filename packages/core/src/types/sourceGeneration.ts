// The boundary to a source generation: wallet code built for another Aztec release, loaded beside
// the app. Only plain data crosses it, so this file imports nothing at runtime. The generation's
// build compiles it against that release's own `@obsidion/core/types`.
import type { FrozenDepositDescriptor, FrozenRefundKind, OxideEnvTuple } from "./index.js"

/** The version of this boundary. Change it on any change a built bundle cannot serve. */
export const SOURCE_GENERATION_PROTOCOL = 5

/** The account's passkey. The page signs, so a generation never touches WebAuthn itself. */
export interface SourcePasskey {
  /** P-256 public key coordinates, 32-byte hex each. */
  publicKey: { x: string; y: string }
  sign(challenge: Uint8Array): Promise<{
    authenticatorData: Uint8Array
    clientDataJSON: Uint8Array
    signature: Uint8Array
  }>
}

export interface SourceAccountKeys {
  /** The account's master secret, Fr hex. */
  secretKey: string
  passkey: SourcePasskey
}

export interface SourceGenerationOpenParams {
  account: SourceAccountKeys
  /** A node of the source rollup. */
  nodeUrl: string
  l1RpcUrl: string
  l1ChainId: number
  network: string
  /** The source profile version's `ContractServiceConfig`. */
  contracts: unknown
  proverEnabled: boolean
}

export interface SourceRefundCandidates {
  maxNotesPerBatch: number
  /** Decimal. */
  maxBatchAmount: string
  candidates: { id: string; amount: string; kind: FrozenRefundKind }[]
}

/** An L1 operation the destination broadcasts. Only an immediate condition crosses. */
export interface SourceL1Operation {
  target: string
  payoutToken: string
  /** Hex. */
  calldata: string
}

/** The executor a refund pays, with its payloads: the destination builds it. Hex. */
export interface SourceExecutorCall {
  executor: string
  userPayload: string
  relayerPayload: string
}

/** `FrozenMigrationRuntime` in plain data. */
export interface SourceRefundRuntime {
  identity: string
  validate(destinationAsset: string): Promise<void>
  candidates(opts?: { fresh?: boolean }): Promise<SourceRefundCandidates>
  build(
    selection: { kind: FrozenRefundKind; ids: string[] },
    executorCall: SourceExecutorCall,
  ): Promise<{ amount: string; operation: SourceL1Operation }>
  refunded(ids: string[]): Promise<boolean>
}

/** A verified Savings withdrawal memo, with plain fields across Aztec generations. */
export interface SourceSavingsMove {
  direction: "in" | "out"
  factory: string
  nonce: string
  recipientCommitment: string
}

/** The account on one source rollup, read through a PXE of the source release. */
export interface SourceGenerationSession {
  /** The account's L2 address on the source rollup. */
  readonly address: string
  /** The account's private balance on a live source deployment's token, decimal. */
  balance(o: { tuple: OxideEnvTuple }): Promise<string>
  /**
   * The SIPAs the source deployment sent this account, with their addresses. Only the source
   * generation knows how its SIPA addresses are formed.
   */
  sipaSources(o: {
    tuple: OxideEnvTuple
    /** Historical resolver senders selected for this deployment. */
    resolverL2Addresses: string[]
    /** The account's stealth public key, decimal coordinates. */
    stealthPublicKey: { x: string; y: string }
    /** The owner's L1 account, which an account-protocol deployment's SIPAs commit to. */
    recoveryAccount?: string
  }): Promise<
    {
      sipaAddress: string
      recipientL2Address: string
      messageSecret: string
      /** What the SIPA's sweeps deposit to on the portal, Fr hex. */
      recipientCommitment: string
    }[]
  >
  /** Savings moves recovered from this account's withdrawals on the source token. */
  savingsMoves(o: { tuple: OxideEnvTuple }): Promise<SourceSavingsMove[]>
  /** What a frozen portal can still refund, or `undefined` while it is live. Amounts decimal. */
  frozenSummary(o: {
    tuple: OxideEnvTuple
    depositDescriptors: () => Promise<FrozenDepositDescriptor[]>
  }): Promise<
    { notes: string; deposits: number; waiting: number; waitingAmount: string } | undefined
  >
  refundRuntime(o: {
    tuple: OxideEnvTuple
    depositDescriptors(opts: { fresh: boolean }): Promise<FrozenDepositDescriptor[]>
    /**
     * Signs each refund's challenge in place of the session's passkey: the page keeps the approvals it was given, so
     * a rebuild after a restart asks for none again.
     */
    signRefund?: SourcePasskey["sign"]
  }): Promise<SourceRefundRuntime>
}

/** What a generation bundle's entry module exports. */
export interface SourceGenerationModule {
  /** The {@link SOURCE_GENERATION_PROTOCOL} the bundle was built against. */
  readonly protocol: number
  /** The Aztec release the bundle is built for. */
  readonly aztecVersion: string
  /** The account's L2 address on this generation's rollups. Needs no node. */
  accountAddress(
    o: {
      /** Fr hex. */
      secretKey: string
      /** The passkey public key, in the hex form `ObsidionWallet.deriveAccountAddress` takes. */
      publicKeyHex: string
    } & Pick<SourceGenerationOpenParams, "network" | "contracts">,
  ): Promise<string>
  /** One session per node for the page's lifetime. */
  open(params: SourceGenerationOpenParams): Promise<SourceGenerationSession>
}
