import { ApprovalNeededError, ApprovalSavedError } from "@obsidion/sdk"
import { bytesToHex, hexToBytes, keccak256, stringToHex, type Hex } from "viem"
import type { IStorageAdapter } from "../storages/adapter"

export interface ApprovalCodec<T> {
  encode(value: T): string
  decode(raw: string): T
}

const jsonCodec: ApprovalCodec<never> = {
  encode: (value) => JSON.stringify(value),
  decode: (raw) => JSON.parse(raw) as never,
}

export const webAuthnAssertionCodec: ApprovalCodec<{
  signature: Uint8Array
  authenticatorData: Uint8Array
  clientDataJSON: Uint8Array
}> = {
  encode: (value) =>
    JSON.stringify({
      signature: bytesToHex(value.signature),
      authenticatorData: bytesToHex(value.authenticatorData),
      clientDataJSON:
        typeof value.clientDataJSON === "string"
          ? stringToHex(value.clientDataJSON)
          : bytesToHex(value.clientDataJSON),
    }),
  decode: (raw) => {
    const value = JSON.parse(raw) as Record<
      "signature" | "authenticatorData" | "clientDataJSON",
      Hex
    >
    return {
      signature: hexToBytes(value.signature),
      authenticatorData: hexToBytes(value.authenticatorData),
      clientDataJSON: hexToBytes(value.clientDataJSON),
    }
  },
}

export class ApprovalGate {
  signal?: AbortSignal
  prompts = true
  approvalsOnly = false
  stopAfterApproval = false

  async approvalPass<T>(step: () => Promise<T>): Promise<T> {
    this.stopAfterApproval = true
    try {
      return await step()
    } finally {
      this.stopAfterApproval = false
    }
  }

  check() {
    this.signal?.throwIfAborted()
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    if (!this.prompts) throw new ApprovalNeededError()
  }
}

export function savedChallengeSigner<C extends Hex | Uint8Array, T>(
  sign: (challenge: C, opts?: { signal?: AbortSignal }) => Promise<T>,
  // eslint-disable-next-line local/legacy-store -- ZKM-1625
  storage: Pick<IStorageAdapter, "getItem" | "setItem">,
  prefix: string,
  codec: ApprovalCodec<T> = jsonCodec,
  gate?: ApprovalGate,
): (challenge: C) => Promise<T> {
  return async (challenge) => {
    const key = `${prefix}/${keccak256(
      typeof challenge === "string" ? challenge : new Uint8Array(challenge),
    )}`
    const saved = await storage.getItem(key)
    if (saved) {
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
      if (gate?.stopAfterApproval) throw new ApprovalSavedError()
      return codec.decode(saved)
    }
    gate?.check()
    const signed = await sign(challenge, { signal: gate?.signal })
    await storage.setItem(key, codec.encode(signed))
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1625
    if (gate?.stopAfterApproval) throw new ApprovalSavedError()
    return signed
  }
}

export const approvalsPrefix = (key: string, signer?: { qx: string; qy: string }): string =>
  signer
    ? `${key}/approvals/${signer.qx.toLowerCase()}:${signer.qy.toLowerCase()}`
    : `${key}/approvals`
