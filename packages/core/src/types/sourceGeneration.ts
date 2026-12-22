import type { FrozenDepositDescriptor, FrozenRefundKind, OxideEnvTuple } from "./index.js"

export const SOURCE_GENERATION_PROTOCOL = 12

export interface SourcePasskey {
  publicKey: { x: string; y: string }
  sign(challenge: Uint8Array): Promise<{
    authenticatorData: Uint8Array
    clientDataJSON: Uint8Array
    signature: Uint8Array
  }>
}

export interface SourceAccountKeys {
  secretKey: string
  passkey: SourcePasskey
}

export interface SourceArtifactManifest {
  profileUrl: string
  profileId: string
  versionId: string
  expectedSha256?: string
}

export interface SourceGenerationOpenParams {
  account: SourceAccountKeys
  nodeUrl: string
  nodeApiKey?: string
  l1RpcUrl: string
  l1ChainId: number
  network: string
  contracts: unknown
  artifacts?: SourceArtifactManifest
  proverEnabled: boolean
  bb?: { memory?: { maximum?: number }; srsSize?: number }
}

export interface SourceRefundCandidates {
  maxNotesPerBatch: number
  maxBatchAmount: string
  waiting?: string
  candidates: {
    id: string
    amount: string
    kind: FrozenRefundKind
    owner?: string
    leafIndex?: string
  }[]
}

export type SourcePaylinkRows = () => Promise<unknown[]>

export interface SourceL1Operation {
  target: string
  payoutToken: string
  calldata: string
}

export interface SourceExecutorCall {
  executor: string
  userPayload: string
  relayerPayload: string
}

export interface SourceRefundRuntime {
  identity: string
  validate(destinationAsset: string): Promise<void>
  candidates(opts?: { fresh?: boolean }): Promise<SourceRefundCandidates>
  plainExecutorCall(recipient: string, relayerTip: string): Promise<SourceExecutorCall>
  build(
    selection: { kind: FrozenRefundKind; ids: string[] },
    executorCall: SourceExecutorCall,
  ): Promise<{ amount: string; operation: SourceL1Operation }>
  refunded(ids: string[]): Promise<boolean>
}

export interface SourceSavingsMove {
  direction: "in" | "out"
  factory: string
  nonce: string
  recipientCommitment: string
}

export interface SourceSipaScan {
  tuple: OxideEnvTuple
  resolverL2Addresses: string[]
  stealthPublicKey: { x: string; y: string }
  recoveryAccount?: string
}

export interface SourceGenerationSession {
  readonly address: string
  readonly rollupAddress: string
  balance(o: { tuple: OxideEnvTuple }): Promise<string>
  sipaSources(o: SourceSipaScan): Promise<
    {
      sipaAddress: string
      recipientL2Address: string
      messageSecret: string
      recipientCommitment: string
    }[]
  >
  history(
    o: SourceSipaScan & {
      accountTag: string
      linkBase: string
      deployments?: OxideEnvTuple[]
      resolveTag?(tag: string): Promise<string | null>
    },
  ): Promise<{ entries: Record<string, string>; short: string[] }>
  registrationDeposit(o: {
    tuple: OxideEnvTuple
    sipa: string
    handle: string
    resolvers: { operator: string; publicKey: { x: string; y: string } }[]
  }): Promise<Record<string, string>>
  resolverDeposit(o: {
    tuple: OxideEnvTuple
    sipa: string
    resolvers: { x: string; y: string }[]
    fromDay: number
    toDay: number
    nonces: { from: number; to: number }
  }): Promise<Record<string, string>>
  savingsMoves(o: { tuple: OxideEnvTuple }): Promise<SourceSavingsMove[]>
  frozenSummary(o: {
    tuple: OxideEnvTuple
    depositDescriptors: () => Promise<FrozenDepositDescriptor[]>
    paylinkRows: SourcePaylinkRows
  }): Promise<
    | {
        notes: string
        links: string
        deposits: number
        waiting: number
        waitingAmount: string
      }
    | undefined
  >
  refundedLinks(o: { tuple: OxideEnvTuple; paylinkRows: SourcePaylinkRows }): Promise<string[]>
  refundRuntime(o: {
    tuple: OxideEnvTuple
    tipRecipient: string
    depositDescriptors(opts: { fresh: boolean }): Promise<FrozenDepositDescriptor[]>
    paylinkRows: SourcePaylinkRows
  }): Promise<SourceRefundRuntime>
}

export interface SourceGenerationModule {
  readonly protocol: number
  readonly aztecVersion: string
  accountAddress(
    o: {
      secretKey: string
      publicKeyHex: string
    } & Pick<SourceGenerationOpenParams, "network" | "contracts">,
  ): Promise<string>
  encodeSipaDeploy(args: {
    implementation: string
    intentHash: string
    recoveryCommitment: string
    rollupVersion: string
    resweepable: boolean
  }): string
  open(params: SourceGenerationOpenParams): Promise<SourceGenerationSession>
}
