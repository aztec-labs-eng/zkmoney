/**
 * The aztec.js `Wallet` a connected dapp talks to, over the wallet-sdk iframe channel.
 *
 * It forwards public reads and contract registration to the zk.money wallet. It asks the user
 * before anything else: a transaction, a simulation, a private read or private events. A private
 * read also takes a passkey signature over a hash of the whole request.
 *
 * This first step sends no transactions: `sendTx` and `createAuthWit` are refused.
 */
import type { ChainInfo } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Aliased, Wallet } from "@aztec-labs/aztec.js/wallet"
import { type FunctionCall, FunctionType } from "@aztec-labs/stdlib/abi"
import { poseidon2Hash } from "@aztec-labs/foundation/crypto/poseidon"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import {
  type DescribedCall,
  describeCall,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"

export type DappRequest =
  | { kind: "simulate"; calls: DescribedCall[] }
  | { kind: "utility"; calls: DescribedCall[] }
  | { kind: "events"; contract: string; event: string; range: string }

export interface PendingRequest {
  id: number
  origin: string
  appId: string
  request: DappRequest
  approve(): void
  reject(): void
}

/** The open requests, for the screen to show. One listener: the dapp screen. */
export class DappRequests {
  private next = 1
  private pending: PendingRequest[] = []
  private listener: ((pending: PendingRequest[]) => void) | undefined

  subscribe(listener: (pending: PendingRequest[]) => void) {
    this.listener = listener
    listener(this.pending)
    return () => {
      if (this.listener === listener) this.listener = undefined
    }
  }

  ask(origin: string, appId: string, request: DappRequest): Promise<void> {
    return new Promise((resolve, reject) => {
      const id = this.next++
      const settle = (ok: boolean) => {
        if (!this.pending.some((p) => p.id === id)) return
        this.pending = this.pending.filter((p) => p.id !== id)
        this.listener?.(this.pending)
        if (ok) resolve()
        else reject(new Error("The user rejected the request in zk.money"))
      }
      this.pending = [
        ...this.pending,
        { id, origin, appId, request, approve: () => settle(true), reject: () => settle(false) },
      ]
      this.listener?.(this.pending)
    })
  }

  /** Rejects every open request: the connection that made them is gone. */
  rejectAll() {
    for (const p of [...this.pending]) p.reject()
  }
}

export interface DappWalletDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  requests: DappRequests
  /** Activity the screen logs: what the dapp did and what it got. */
  log: (line: string) => void
  /** Aborted when the connection ends: nothing this adapter started may ask or sign after. */
  signal: AbortSignal
}

/** Separates read-consent signatures from authwits, whose message hashes have another shape. */
const READ_DOMAIN = Fr.fromBufferReduce(Buffer.from("zk.money dapp private read".padEnd(32, " ")))

/**
 * A field that commits to the read as the wallet will run it (method, payload, options), for the
 * passkey to sign with a fresh nonce. The display model is not enough: two reads can look alike.
 */
async function requestDigest(
  origin: string,
  appId: string,
  method: string,
  inputs: unknown,
): Promise<Fr> {
  const text = jsonStringify({ origin, appId, method, inputs })
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  return Fr.fromBufferReduce(Buffer.from(digest))
}

export function createDappWallet(origin: string, appId: string, deps: DappWalletDeps): Wallet {
  const { wallet, account, requests, log } = deps
  const user = account.getAddress()

  const live = () => {
    if (deps.signal.aborted) throw new Error("The connection to zk.money ended")
  }
  const ask = async (request: DappRequest) => {
    live()
    await requests.ask(origin, appId, request)
    live()
  }

  /** A passkey signature over the read as it will run: the user's consent to a private read. */
  const passkeyConsent = async (method: string, inputs: unknown) => {
    live()
    const digest = await requestDigest(origin, appId, method, inputs)
    live()
    await account
      .getAuthProvider()
      .createAuthWit(await poseidon2Hash([READ_DOMAIN, digest, Fr.random()]), {
        signal: deps.signal,
      })
  }

  /** Approval, then the passkey over exactly the inputs the read will run with, then the read. */
  const askRead = async <T>(
    request: DappRequest,
    method: string,
    inputs: unknown,
    run: () => Promise<T>,
  ): Promise<T> => {
    await ask(request)
    await passkeyConsent(method, inputs)
    live()
    try {
      return await run()
    } finally {
      // Neither a result nor an error goes to a connection that ended meanwhile.
      live()
    }
  }

  const describe = (calls: FunctionCall[]) =>
    Promise.all(calls.map((c) => describeCall(wallet, c.to, c.selector, c.args)))


  const dapp: Partial<Wallet> = {
    getChainInfo: () => wallet.getChainInfo(),
    getContractMetadata: (address) => wallet.getContractMetadata(address),
    getContractClassMetadata: (id) => wallet.getContractClassMetadata(id),
    registerSender: async (address) => {
      log(`registered sender ${address.toString().slice(0, 10)}…`)
      return wallet.registerSender(address)
    },
    getAddressBook: () => Promise.resolve([]),
    getAccounts: (): Promise<Aliased<AztecAddress>[]> =>
      Promise.resolve([{ alias: "zk.money", item: user }]),
    registerContract: async (instance, artifact, secretKey) => {
      if (secretKey) throw new Error("zk.money does not register contract keys for a dapp")
      log(`registered contract ${artifact?.name ?? "(class already known)"}`)
      await wallet.registerContract(instance, artifact)
    },
    registerContractClass: (artifact) => wallet.registerContractClass(artifact),

    simulateTx: async (exec, opts) => {
      if (!opts.from || !(opts.from as AztecAddress).equals?.(user)) {
        throw new Error("a dapp simulates as the connected account only")
      }
      const effective = { ...opts, from: user }
      // A public view reads only public state, which anyone can read from a node.
      const publicViews = exec.calls.every((c) => c.type === FunctionType.PUBLIC && c.isStatic)
      log(`${publicViews ? "public view" : "simulate"} ${exec.calls.map((c) => c.name).join(", ")}`)
      if (publicViews) return wallet.simulateTx(exec, effective)
      return askRead(
        { kind: "simulate", calls: await describe(exec.calls) },
        "simulateTx",
        [exec, effective],
        () => wallet.simulateTx(exec, effective),
      )
    },
    executeUtility: async (call, opts) => {
      const effective = { scopes: [user], authWitnesses: opts.authWitnesses }
      log(`private read ${call.name}`)
      return askRead(
        { kind: "utility", calls: await describe([call]) },
        "executeUtility",
        [call, effective],
        () => wallet.executeUtility(call, effective),
      )
    },
    getPrivateEvents: async (event, filter) => {
      const effective = { ...filter, scopes: [user] }
      const { contractAddress, scopes: _scopes, ...range } = effective
      log(`private events of ${contractAddress.toString().slice(0, 10)}…`)
      return askRead(
        {
          kind: "events",
          contract: contractAddress.toString(),
          event:
            (event as { eventSelector?: { toString(): string } }).eventSelector?.toString() ?? "?",
          range: JSON.stringify(range, (_k, v) => (typeof v === "bigint" ? v.toString() : v)),
        },
        "getPrivateEvents",
        [event, effective],
        () => wallet.getPrivateEvents(event, effective),
      )
    },

    sendTx: () => Promise.reject(new Error("zk.money does not send dapp transactions yet")),
    createAuthWit: () => Promise.reject(new Error("zk.money does not sign for dapps yet")),
    profileTx: () => Promise.reject(new Error("zk.money does not profile dapp transactions")),
    requestCapabilities: (manifest) =>
      Promise.resolve({
        version: "1.0",
        granted: manifest.capabilities,
        wallet: { name: "zk.money", version: "dapp-connect-prototype" },
      } as never),
  }

  dapp.batch = (async (methods: { name: keyof Wallet; args: unknown[] }[]) => {
    const out = []
    for (const m of methods) {
      const fn = dapp[m.name] as (...a: unknown[]) => Promise<unknown>
      out.push({ name: m.name, result: await fn(...m.args) })
    }
    return out
  }) as unknown as Wallet["batch"]

  return dapp as Wallet
}

export type { ChainInfo }
