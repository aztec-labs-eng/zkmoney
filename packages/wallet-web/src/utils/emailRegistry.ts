import { AccountWallet, NoFeePaymentMethod, SendMethodOptions } from "@aztec/aztec.js"
import { KernelAccountWalletWithKey } from "src/backend"
import { PXE } from "@aztec/circuit-types"
import { AztecAddress, deriveKeys, Fr, GasSettings } from "@aztec/circuits.js"
import { EmailRegistryContract } from "@obsidion/kernel"
import { getTestAccounts } from "src/utils/testAccounts"
import { Fieldable } from "@aztec/foundation/serialize"
import { jwtDecode } from "jwt-decode"
import { Base64, Bytes, Hex } from "ox"
import { bnToLimbStrArray } from "@mach-34/noir-bignum-paramgen"
import { utils } from "@shield-labs/utils"
import { pedersenHash, noirPackBytes, toBoundedVec, splitJwt, decodeJwt } from "./zklogin/utils.js"
import { PublicKeyRegistry } from "./zklogin/PublicKeyRegistry.js"
import { poseidon2Hash } from "@aztec/foundation/crypto"

const JWT_HEADER_MAX_LEN = 256
const JWT_PAYLOAD_JSON_MAX_LEN = 768
const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
const JWT_SUB_MAX_LEN = 64
const JWT_AUD_MAX_LEN = 256

interface GoogleJwtPayload {
  email: string
  sub: string
  aud: string
}

export async function prepareJwtFromGoogle(jwt: string, publicKeyRegistry: PublicKeyRegistry) {
  const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)
  console.log("headerBase64Url", headerBase64Url)
  console.log("payloadBase64Url", payloadBase64Url)
  console.log("signatureBase64Url", signatureBase64Url)

  const header_and_payload = toBoundedVec(
    Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
    JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
  )
  console.log("header_and_payload", header_and_payload)

  const payload_json = utils.arrayPadEnd(
    Array.from(Base64.toBytes(payloadBase64Url)),
    JWT_PAYLOAD_JSON_MAX_LEN,
    " ".charCodeAt(0),
  )
  console.log("payload_json", payload_json)

  const sigHex = Base64.toHex(signatureBase64Url)
  console.log("sigHex", sigHex)

  const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)
  console.log("signature_limbs", signature_limbs)

  const jwtDecoded = decodeJwt(jwt)
  console.log("jwtDecoded", jwtDecoded)

  const publicKey = await publicKeyRegistry.getPublicKeyByKid(jwtDecoded.header.kid)
  console.log("publicKey", publicKey)

  const { accountId: account_id, salt } = await getAccountIdFromJwt(jwtDecoded)

  console.log("account_id", account_id)
  console.log("salt", salt)

  const jwt_iat = jwtDecoded.payload.iat
  console.log("jwt_iat", jwt_iat)

  const jwt_nonce = toNoirNonce(jwtDecoded.payload.nonce)
  console.log("jwt_nonce", jwt_nonce)

  const email1 = jwtDecode<GoogleJwtPayload>(jwt)
  console.log("email1", email1)

  const email = email1.email
  console.log("email", email)

  const emailField: Fieldable[] = Array.from(Buffer.from(email))
  const emailHash = poseidon2Hash(emailField)
  //hash the email
  //can anyone just stick in this input?
  const input = {
    header_and_payload,
    payload_json,
    signature_limbs,
    account_id,
    salt,
    jwt_iat,
    jwt_nonce,
    public_key_limbs: publicKey.limbs.public_key_limbs,
    public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
    public_key_hash: publicKey.hash,
    email: emailHash,
  }

  return input
}

export const getEmailRegistry = async (
  pxe: PXE,
  sync?: boolean,
): Promise<EmailRegistryContract | undefined> => {
  const storedEmailRegistry = localStorage.getItem("email_registry")
  console.debug("storedEmailRegistry: ", storedEmailRegistry)

  const deployer = (await getTestAccounts(pxe))[0]
  console.debug("deployer: ", await deployer.getPXEInfo())

  if (storedEmailRegistry) {
    try {
      const emailRegistry = await EmailRegistryContract.at(
        AztecAddress.fromString(storedEmailRegistry),
        deployer,
      )
      console.debug("emailRegistry initalized: ", emailRegistry)
      return emailRegistry
    } catch (error) {
      //assuming pxe is gone while local storgae is still here
      localStorage.removeItem("email_registry")
      let emailRegistrySecretKey = Fr.random()
      let emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys
      const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
        emailRegistryPublicKeys,
        deployer,
        deployer.getAddress(),
      )
      const emailRegistry = await emailRegistryDeployment.send().deployed()
      console.log("deployed email registry")

      localStorage.setItem("email_registry", emailRegistry.address.toString())
      return emailRegistry
    }
  } else {
    console.log("sync: ", sync)
    if (sync) return undefined
    console.debug("deploying new email registry...")
    console.debug("deployer: ", deployer.getAddress().toString())

    let emailRegistrySecretKey = Fr.random()
    let emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys
    const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
      emailRegistryPublicKeys,
      deployer,
      deployer.getAddress(),
    )

    const emailRegistry = await emailRegistryDeployment.send().deployed()
    console.log("deployed email registry")

    localStorage.setItem("email_registry", emailRegistry.address.toString())
    return emailRegistry
  }
}

//this will be the call that the user makes to register their email.
//can make the type for the credentialResponse.

//using the aztec posiedon for now.
//acc not sure how the pop up happens.

export const registerEmail = async (
  emailRegistry: EmailRegistryContract,
  account: KernelAccountWalletWithKey | AccountWallet,
  // decodedCredential: any,
  input: any, //TODO: add the type
) => {
  const storedEmailRegistry = localStorage.getItem("email_registry")
  if (!storedEmailRegistry) return

  // const email = decodedCredential.email
  // const emailField: Fieldable[] = Array.from(Buffer.from(email))
  // const emailHash = poseidon2Hash(emailField)

  const nonce = Fr.random()

  const sendOptions: SendMethodOptions = {
    fee: {
      gasSettings: GasSettings.default({
        maxFeesPerGas: await account.getCurrentBaseFees(),
      }),
    },
    nonce: nonce,
    cancellable: true,
  }

  const call = emailRegistry.withWallet(account).methods.new_add_email(input)
  const tx = call.send({ ...sendOptions })
  const txHash = await tx.getTxHash()

  // Return the request for the user to sign
  return {
    txHash,
  }
}

const getAccountIdFromJwt = async (jwtDecoded: any) => {
  const { Fr } = await import("@aztec/bb.js")
  const salt = Fr.ZERO
  const accountId = (
    await pedersenHash([
      ...noirPackBytes(
        utils.arrayPadEnd(Array.from(Bytes.fromString(jwtDecoded.payload.sub)), JWT_SUB_MAX_LEN, 0),
      ),
      ...noirPackBytes(
        utils.arrayPadEnd(Array.from(Bytes.fromString(jwtDecoded.payload.aud)), JWT_AUD_MAX_LEN, 0),
      ),
      salt,
    ])
  ).toString() as `0x${string}`

  return { accountId, salt: salt.toString() as `0x${string}` }
}

const toNoirNonce = (nonce: string) => Array.from(Bytes.fromString(nonce))
