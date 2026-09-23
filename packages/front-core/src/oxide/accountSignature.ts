import {
  accountPersonalSignHash,
  encodeR1UserOpSignature,
  type R1PublicKeyArg,
  type WebAuthnAuthArg,
} from "@oxide/l1-contracts"
import type { Address, Hex, PrivateKeyAccount } from "viem"
import type { OxideL1Reader } from "./oxideRegistration"

export interface AccountPasskey {
  key: R1PublicKeyArg
  sign: (challenge: Hex) => Promise<WebAuthnAuthArg>
}

export async function signAccountDigest(args: {
  account: Address
  chainId: number
  hash: Hex
  bootstrap: PrivateKeyAccount
  reader: Pick<OxideL1Reader, "getCode" | "readAuthKeys">
  passkey?: AccountPasskey
}): Promise<Hex> {
  const challenge = accountPersonalSignHash(args.account, args.chainId, args.hash)
  const code = await args.reader.getCode(args.account)
  const keys = code && code !== "0x" ? await args.reader.readAuthKeys(args.account, 64) : []
  if (!keys.length) return args.bootstrap.sign({ hash: challenge })
  const passkey = args.passkey
  if (!passkey) throw new Error("Unlock the installed account passkey to sign")
  const index = keys.findIndex(
    ({ key }) =>
      key.qx.toLowerCase() === passkey.key.qx.toLowerCase() &&
      key.qy.toLowerCase() === passkey.key.qy.toLowerCase(),
  )
  if (index < 0) throw new Error("This passkey is not installed on the recovery account")
  return encodeR1UserOpSignature(BigInt(index), await passkey.sign(challenge))
}
