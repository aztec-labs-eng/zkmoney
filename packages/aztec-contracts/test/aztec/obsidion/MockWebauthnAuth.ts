// import { AuthWitness } from "@aztec/circuit-types"
// import { Fr } from "@aztec/foundation/fields"
// import { AztecAddress } from "@aztec/circuits.js"
// import * as viem from "viem"
// import * as viemAa from "viem/account-abstraction"
// import { AuthWitnessProvider } from "@aztec/aztec.js"

// export interface ObsidionAuthenticatorInterface extends AuthWitnessProvider {
//   getAddress(): AztecAddress
//   getSigningPrivateKey(): any
//   getSigningType(): number
//   getInitParams(): Fr[]
//   createAuthWit(messageHash: Fr): Promise<AuthWitness>
// }

// export class WebauthnAuthenticator implements ObsidionAuthenticatorInterface {
//   constructor(
//     private address: AztecAddress,
//     private credentialId: string,
//     private publicKey: Buffer,
//   ) {}

//   getAddress() {
//     return this.address
//   }

//   getCredentialId() {
//     return this.credentialId
//   }
//   getPubkey() {
//     return this.publicKey
//   }

//   getSigningType() {
//     return SIGN_KEY_TYPE.WEB_AUTHN
//   }

//   getSigningPrivateKey() {
//     return undefined
//   }

//   getInitParams() {
//     return padDeploymentArgs(this.publicKey)
//   }

//   async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
//     console.log("createAuthWit...")
//     console.log("messageHash: ", messageHash.toString())
//     const webauthnParams = {
//       credential: {
//         id: this.credentialId,
//         publicKey: viem.stringToHex(this.publicKey.toString("hex")),
//       },
//     }

//     const webauthnAccount = viemAa.toWebAuthnAccount(webauthnParams)
//     const sig = await webauthnAccount.sign({ hash: messageHash.toString() })
//     const challengeIndex = sig.webauthn.challengeIndex + `"challenge":"`.length
//     console.log("sig", sig)
//     console.log("sig.signature", sig.signature)
//     console.log("sig.webauthn.clientDataJSON", sig.webauthn.clientDataJSON)
//     console.log("sig.webauthn.clientDataJSON.length", sig.webauthn.clientDataJSON.length)
//     console.log("sig.webauthn.authenticatorData", sig.webauthn.authenticatorData)
//     console.log("challengeIndex", challengeIndex)

//     const signature = {
//       signature: Array.from(viem.toBytes(sig.signature)),
//       clientDataJSON: Array.from(viem.toBytes(viem.stringToHex(sig.webauthn.clientDataJSON))),
//       authenticatorData: Array.from(viem.toBytes(sig.webauthn.authenticatorData)),
//       challengeIndex,
//     }
//     const result: Fr[] = []
//     let lenEach = 0
//     for (const value of signature.signature) {
//       result.push(new Fr(value))
//       lenEach++
//     }
//     console.log("sig len: ", lenEach)
//     lenEach = 0

//     for (const value of signature.authenticatorData) {
//       result.push(new Fr(value))
//       lenEach++
//     }
//     console.log("authdata len: ", lenEach)
//     lenEach = 0

//     for (const value of signature.clientDataJSON) {
//       result.push(new Fr(value))
//       lenEach++
//     }
//     console.log("clientdata len: ", lenEach)
//     // result.push(new Fr(signature.challengeIndex));

//     console.log("signature in createAuthWit: ", result)
//     const witness = padWitness([new Fr(IS_INIT_FLAG.NOT_INIT), this.address.toField(), ...result])
//     console.log("padded witness in createAuthWit: ", witness)
//     return Promise.resolve(new AuthWitness(messageHash, witness))
//   }
// }

// // export function arrayPadEnd<T>(
// // 	array: T[],
// // 	targetLength: number,
// // 	padValue: T
// // ): T[] {
// // 	assert(array.length <= targetLength, "arrayPadEnd: array too long");
// // 	const newArray = array.slice();
// // 	while (newArray.length < targetLength) {
// // 		newArray.push(padValue);
// // 	}
// // 	return newArray;
// // }
// export const MAX_OWNER_LEN = 5
// export const MAX_WITNESS_LEN = 500
// export const MAX_INSTALL_KEYS_LEN = 500
// export const VALIDATE_SELECTOR = 0xdd0526f3
// export const INSTALL_SELECTOR = 0x7b42afcc
// export const UNINSTALL_SELECTOR = 0x0d638f30
// const IS_INIT_FLAG = {
//   NOT_INIT: 0,
//   INIT: 1,
// }

// type Witness = (Fr | number)[]

// export function padWitness(witness: Witness): Witness {
//   if (witness.length < MAX_WITNESS_LEN) {
//     witness = [...witness, ...new Array<Fr>(MAX_WITNESS_LEN - witness.length).fill(Fr.ZERO)]
//   }
//   return witness
// }

// export function padDeploymentArgs(args: Buffer | Fr[]): Fr[] {
//   console.log("padDeploymentArgs...")
//   if (!args) {
//     console.error("args is undefined or null")
//     return new Array(MAX_WITNESS_LEN).fill(Fr.ZERO)
//   }

//   let fieldArray: Fr[]
//   if (Buffer.isBuffer(args) || (args as any).type === "Buffer") {
//     console.log("args is buffer")
//     const bufferData = Buffer.isBuffer(args) ? args : Buffer.from((args as any).data)
//     fieldArray = Array.from(bufferData).map((arg) => new Fr(BigInt(arg)))
//   } else {
//     console.log("args is not buffer")
//     fieldArray = args as Fr[]
//   }

//   if (!Array.isArray(fieldArray) || fieldArray.length === 0) {
//     console.error("fieldArray is not a valid array")
//     return new Array(MAX_WITNESS_LEN).fill(Fr.ZERO)
//   }

//   const argsLength = fieldArray.length
//   if (argsLength > MAX_INSTALL_KEYS_LEN) {
//     throw new Error(`Length ${argsLength} exceeds MAX_INSTALL_KEYS_LEN (${MAX_INSTALL_KEYS_LEN})`)
//   }

//   fieldArray = padFrArray(fieldArray, MAX_WITNESS_LEN)
//   console.log("len after padded: ", fieldArray.length)
//   return fieldArray
// }

// export function padFrArray(array: Fr[], len: number) {
//   return [...array, ...new Array<Fr>(len - array.length).fill(Fr.ZERO)]
// }

// export function padArray(array: any[], len: number, value: any) {
//   return [...array, ...new Array<any>(len - array.length).fill(value)]
// }

// export enum SIGN_KEY_TYPE {
//   WEB_AUTHN = 1,
//   ECDSA_K256 = 2,
//   SCHNORR = 3,
//   MULTISIG = 4,
// }

// type WebAuthnData = {
//   credentialId: string
//   pubkey: string
// }

// type SignKeyConfig = {
//   type: SIGN_KEY_TYPE
//   webauthnData: WebAuthnData
//   ecdsaKey: string
//   schnorrKey: string
// }

// const STORAGE_KEY_PREFIX = "obsidion_wallet_"

// const storageKey = {
//   accounts: `${STORAGE_KEY_PREFIX}accounts`,
//   currentIndex: `${STORAGE_KEY_PREFIX}current_index`,
//   encKeyConfig: `${STORAGE_KEY_PREFIX}enc_key_config`,
// }
