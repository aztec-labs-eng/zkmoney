import {
  BaseError,
  ContractFunctionRevertedError,
  HttpRequestError,
  type Address,
  type PublicClient,
} from "viem"
import { resolveName } from "@obsidion/l1-contracts/sipa_resolver.js"

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

export class SipaNameUndepositableError extends Error {
  constructor(name: string, options?: ErrorOptions) {
    super(`"${name}" cannot receive deposits`, options)
    this.name = "SipaNameUndepositableError"
  }
}

const isUndepositableRefusal = (err: unknown) =>
  err instanceof BaseError && !!err.walk((e) => e instanceof HttpRequestError && e.status === 409)

export const isSipaNameUnregistered = (err: unknown) =>
  err instanceof BaseError &&
  !!err.walk(
    (e) =>
      e instanceof ContractFunctionRevertedError && e.data?.errorName === "Resolver__UserNotFound",
  )

export async function resolveSipaAddress(
  publicClient: PublicClient,
  sipaResolver: Address,
  name: string,
): Promise<Address> {
  const address = await resolveName(publicClient, sipaResolver, name).catch((err: unknown) => {
    throw isUndepositableRefusal(err) ? new SipaNameUndepositableError(name, { cause: err }) : err
  })
  if (address.toLowerCase() === ZERO_ADDRESS) {
    throw new Error(`SIPA resolve returned the zero address for "${name}"`)
  }
  return address
}

export { predictSIPA } from "@obsidion/l1-contracts/sipa_factory.js"
