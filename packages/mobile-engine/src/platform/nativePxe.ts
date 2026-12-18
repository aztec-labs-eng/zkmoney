import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import {
  contractArtifactFromBuffer,
  contractArtifactToBuffer,
  EventSelector,
  type ContractArtifact,
  type FunctionCall,
} from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  CompleteAddress,
  ContractInstancePreimageWithAddressSchema,
  type ContractInstancePreimage,
  type ContractInstancePreimageWithAddress,
  type PartialAddress,
} from "@aztec-labs/stdlib/contract"
import { NoteDao } from "@aztec-labs/stdlib/note"
import {
  BlockHeader,
  inTxSchema,
  TxExecutionRequest,
  TxProfileResult,
  TxProvingResult,
  TxSimulationResult,
  UtilityExecutionResult,
} from "@aztec-labs/stdlib/tx"
import { WalletError } from "@obsidion/core/errors"
import type { ObsidionWallet } from "@obsidion/sdk"
import type { WebKitScope } from "./host"

/** The TypeScript PXE the wallet runs on, whose methods this one answers. */
type PXE = Parameters<typeof ObsidionWallet.createWithPXE>[0]
type AccountPrivacyKeys = Parameters<PXE["registerAccount"]>[0]
type NotesFilter = Parameters<PXE["debug"]["getNotes"]>[0]
type SimulateTxOpts = Parameters<PXE["simulateTx"]>[1]
type ProveTxOpts = Parameters<PXE["proveTx"]>[1]
type ProfileTxOpts = Parameters<PXE["profileTx"]>[1]
type ExecuteUtilityOpts = Parameters<PXE["executeUtility"]>[1]
type TaggingSecretSource = Parameters<PXE["registerTaggingSecretSource"]>[0]
type RegisteredTaggingSecretSource = Awaited<ReturnType<PXE["getTaggingSecretSources"]>>[number]
type PackedPrivateEvent = Awaited<ReturnType<PXE["getPrivateEvents"]>>[number]
/** A stdlib schema. Some parse asynchronously, as the TypeScript PXE's JSON-RPC client reads them. */
type Schema<T> = { parseAsync(value: unknown): Promise<T> }

/** Runs one PXE call: the method's name and its arguments as JSON, answered with its result as JSON. */
export type PxeTransport = (method: string, args: string) => Promise<string>

/** What the app needs to open its PXE over the node the page booted on. */
export interface NativePxeOpen {
  nodeUrl: string
  nodeApiKey?: string
  l1ChainId: number
  rollupVersion: number
  /** Names the PXE's store, as the rollup names the page's own. */
  rollupAddress: string
  proverEnabled: boolean
}

/** The app's aztec-rs PXE (internal-docs/mobile/native-pxe.md). */
export interface NativePxeHost {
  /** Opens the PXE, or the one already open for the same rollup. */
  open(options: NativePxeOpen): Promise<NativePxe>
}

/**
 * The app's PXE of this build's Aztec major, which runs in place of the page's. Absent in a plain
 * browser, unless `devUrl` names a `native-pxe-dev` server, and in an app built without one.
 * `proved` runs once a transaction's proof is made, which ends a payment's proving step.
 */
export function nativePxeHost(
  scope: WebKitScope,
  aztecMajor: string,
  proved: () => void,
  devUrl?: string,
): NativePxeHost | undefined {
  const handler = scope.webkit?.messageHandlers?.[`zkmPxeV${aztecMajor}`]
  if (handler) {
    const transport: PxeTransport = async (method, args) => {
      const reply = await handler.postMessage({ method, args })
      if (typeof reply !== "string")
        throw new WalletError("invariant", `the app's PXE replied to ${method} without JSON`)
      return reply
    }
    return {
      async open(options) {
        await handler.postMessage({ open: JSON.stringify(options) })
        return new NativePxe(transport, proved)
      },
    }
  }
  if (!devUrl) return undefined
  // The dev server opened its PXE from its own config, so opening only checks that it answers.
  const transport = devTransport(devUrl)
  return {
    async open() {
      const pxe = new NativePxe(transport, proved)
      await pxe.getRegisteredAccounts()
      return pxe
    },
  }
}

/** Calls a `native-pxe-dev` server over HTTP. */
export function devTransport(url: string): PxeTransport {
  return async (method, args) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ method, args }),
    })
    const body = (await response.json()) as { result?: unknown; error?: string }
    if (body.error !== undefined) throw new WalletError("unknown", body.error)
    return JSON.stringify(body.result ?? null)
  }
}

/**
 * The page's side of the app's PXE. It has the methods of the TypeScript PXE the wallet calls, each
 * sent to the app with its arguments in the JSON the stdlib schemas write, and its result read back
 * with them. The account's message-signing and fallback secret keys never leave the page.
 */
export class NativePxe {
  /** The TypeScript PXE's `debug.getNotes`, which the wallet's note reads call. */
  readonly debug = {
    getNotes: async (filter: NotesFilter): Promise<NoteDao[]> => {
      const notes = await this.call<string[]>("getNotes", [filter])
      return notes.map((hex) => NoteDao.fromBuffer(Buffer.from(hex.replace(/^0x/, ""), "hex")))
    },
  }

  constructor(
    private readonly transport: PxeTransport,
    private readonly proved: () => void = () => {},
  ) {}

  /** The PXE as the wallet types it. It has every method the wallet calls on one. */
  asPxe(): PXE {
    return this as unknown as PXE
  }

  sync(): Promise<void> {
    return this.call("sync", [])
  }

  async getSyncedBlockHeader(): Promise<BlockHeader> {
    return this.read("getSyncedBlockHeader", [], BlockHeader.schema)
  }

  async getContractInstance(
    address: AztecAddress,
  ): Promise<ContractInstancePreimageWithAddress | undefined> {
    const instance = await this.call<unknown>("getContractInstance", [address])
    return instance === null
      ? undefined
      : ContractInstancePreimageWithAddressSchema.parseAsync(instance)
  }

  async getContractArtifact(id: Fr): Promise<ContractArtifact | undefined> {
    const text = await this.call<string | null>("getContractArtifact", [id])
    return text === null ? undefined : contractArtifactFromBuffer(Buffer.from(text, "utf-8"))
  }

  async getContracts(): Promise<AztecAddress[]> {
    const addresses = await this.call<string[]>("getContracts", [])
    return addresses.map((address) => AztecAddress.fromStringUnsafe(address))
  }

  async getRegisteredAccounts(): Promise<CompleteAddress[]> {
    const accounts = await this.call<unknown[]>("getRegisteredAccounts", [])
    return Promise.all(accounts.map((account) => CompleteAddress.schema.parseAsync(account)))
  }

  async registerAccount(
    keys: AccountPrivacyKeys,
    partialAddress: PartialAddress,
  ): Promise<CompleteAddress> {
    // Only the keys the PXE keeps: the object the wallet passes may hold more of the account's.
    const privacyKeys: AccountPrivacyKeys = {
      masterNullifierHidingSecretKey: keys.masterNullifierHidingSecretKey,
      masterIncomingViewingSecretKey: keys.masterIncomingViewingSecretKey,
      masterOutgoingViewingSecretKey: keys.masterOutgoingViewingSecretKey,
      masterTaggingSecretKey: keys.masterTaggingSecretKey,
      masterMessageSigningPublicKey: keys.masterMessageSigningPublicKey,
      masterFallbackPublicKey: keys.masterFallbackPublicKey,
    }
    return this.read("registerAccount", [privacyKeys, partialAddress], CompleteAddress.schema)
  }

  async registerContractClass(artifact: ContractArtifact): Promise<void> {
    await this.call("registerContractClass", [contractArtifactToBuffer(artifact).toString("utf-8")])
  }

  async registerContract(instance: ContractInstancePreimage): Promise<AztecAddress> {
    return AztecAddress.fromStringUnsafe(await this.call<string>("registerContract", [instance]))
  }

  async registerTaggingSecretSource(source: TaggingSecretSource): Promise<void> {
    await this.call("registerTaggingSecretSource", [source])
  }

  async getTaggingSecretSources(filter?: {
    kind?: RegisteredTaggingSecretSource["kind"]
  }): Promise<RegisteredTaggingSecretSource[]> {
    const sources = await this.call<
      {
        kind: RegisteredTaggingSecretSource["kind"]
        sender?: string
        recipient?: string
        secret?: string
      }[]
    >("getTaggingSecretSources", [filter ?? null])
    return sources.map((source): RegisteredTaggingSecretSource => {
      if (source.kind === "address-derived")
        return { kind: source.kind, sender: AztecAddress.fromStringUnsafe(source.sender!) }
      return {
        kind: source.kind,
        recipient: AztecAddress.fromStringUnsafe(source.recipient!),
        secret: Point.fromString(source.secret!),
      }
    })
  }

  async simulateTx(request: TxExecutionRequest, opts: SimulateTxOpts): Promise<TxSimulationResult> {
    return this.read("simulateTx", [request, opts], TxSimulationResult.schema)
  }

  async proveTx(request: TxExecutionRequest, opts: ProveTxOpts): Promise<TxProvingResult> {
    const proof = await this.call<unknown>("proveTx", [request, opts])
    this.proved()
    return TxProvingResult.schema.parseAsync(proof)
  }

  async profileTx(request: TxExecutionRequest, opts: ProfileTxOpts): Promise<TxProfileResult> {
    return this.read("profileTx", [request, opts], TxProfileResult.schema)
  }

  async executeUtility(
    call: FunctionCall,
    opts: ExecuteUtilityOpts,
  ): Promise<UtilityExecutionResult> {
    return this.read("executeUtility", [call, opts], UtilityExecutionResult.schema)
  }

  async getPrivateEvents(
    eventSelector: EventSelector,
    filter: Parameters<PXE["getPrivateEvents"]>[1],
  ): Promise<PackedPrivateEvent[]> {
    const events = await this.call<
      {
        packedEvent: string[]
        eventSelector: string
        l2BlockNumber: number
        l2BlockHash: string
        txHash: string
      }[]
    >("getPrivateEvents", [eventSelector, filter])
    return Promise.all(
      events.map(async (event) => ({
        ...(await inTxSchema().parseAsync(event)),
        packedEvent: event.packedEvent.map((field) => Fr.fromString(field)),
        eventSelector: EventSelector.fromString(event.eventSelector),
      })),
    )
  }

  stop(): Promise<void> {
    return this.call("stop", [])
  }

  private async read<T>(method: string, args: unknown[], schema: Schema<T>): Promise<T> {
    return schema.parseAsync(await this.call<unknown>(method, args))
  }

  private async call<T>(method: string, args: unknown[]): Promise<T> {
    return JSON.parse(await this.transport(method, jsonStringify(args))) as T
  }
}
