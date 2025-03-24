// import {
//   AccountWalletWithSecretKey,
//   Fr,
//   PXE,
//   createLogger,
//   deriveKeys,
//   Logger,
//   SendMethodOptions,
//   NoFeePaymentMethod,
//   AccountWallet,
// } from "@aztec/aztec.js"
// import { AztecAddress, GasSettings } from "@aztec/circuits.js"
// import { EmailRegistryContract } from "../../../src/artifacts/EmailRegistry.js"
// import { PublicKeyRegistry } from "./PubKeyRegistryHelper.js"
// import { sendEmptyTxs } from "../../../src/kernel/utils/helper.js"
// import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
// import { Base64, Bytes, Hex } from "ox"
// import { bnToLimbStrArray } from "@mach-34/noir-bignum-paramgen"
// import { utils } from "@shield-labs/utils"
// // import {
// //   noirPackBytes,
// //   toBoundedVec,
// //   splitJwt,
// //   decodeJwt,
// //   blockNumberToNoirNonce,
// // } from "./utilstest.js"
// import { poseidon2Hash } from "@zkpassport/poseidon2"
// import { KernelAccountWalletWithKey } from "../../../src/kernel/KernelAccountWalletWithKey.js"

// const JWT_HEADER_MAX_LEN = 256
// const JWT_PAYLOAD_JSON_MAX_LEN = 768
// const JWT_PAYLOAD_MAX_LEN = Math.ceil(JWT_PAYLOAD_JSON_MAX_LEN / 3) * 4
// export const JWT_SUB_MAX_LEN = 64
// const JWT_AUD_MAX_LEN = 128
// export const EMAIL_LEN = 64
// const JWT_ISS_MAX_LEN = 32

// const STORAGE_KEY_PREFIX = "obsidion_wallet_"
// const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010"

// export class EmailRegistryDeployer {
//   private pxe: PXE
//   private logger: Logger
//   private emailRegistry: EmailRegistryContract | null = null

//   constructor(pxe: PXE) {
//     this.pxe = pxe
//     this.logger = createLogger("EmailRegistry")
//   }

//   async getTestAccounts() {
//     const accs = await getDeployedTestAccountsWallets(this.pxe)
//     return accs
//   }

//   async deployAndInitialize() {
//     this.logger.info("Starting email registry deployment...")
//     const deployer = (await this.getTestAccounts())[0]
//     this.logger.info("Got deployer account:", await deployer!.getPXEInfo())

//     // Deploy new email registry contract
//     this.logger.info("Deploying new email registry contract...")
//     let emailRegistrySecretKey = Fr.random()
//     let emailRegistryPublicKeys = (await deriveKeys(emailRegistrySecretKey)).publicKeys

//     // Set up fee payment for deployment
//     // const fpcAddress = new AddressGetter().getFpcAddress()
//     // if (!fpcAddress) {
//     //   throw new Error("FPC address not found")
//     // }

//     const fees = await this.pxe.getCurrentBaseFees()
//     const gasSettings = GasSettings.default({
//       maxFeesPerGas: fees,
//     })

//     // const paymentMethod = new FeeJuicePaymentMethod(fpcAddress)
//     //for testing
//     const paymentMethod = new NoFeePaymentMethod()
//     const options: SendMethodOptions = {
//       fee: { gasSettings, paymentMethod },
//     }

//     const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
//       emailRegistryPublicKeys,
//       deployer!,
//       deployer!.getAddress(),
//     )

//     this.emailRegistry = await emailRegistryDeployment.send(options).deployed()
//     this.logger.info(
//       "Successfully deployed new email registry at:",
//       this.emailRegistry.address.toString(),
//     )

//     //initialise the public key registry and update contract with Google's keys
//     const publicKeyRegistry = new PublicKeyRegistry()
//     this.logger.info("Fetching Google public keys...")

//     // Get all keys from Google's endpoint
//     const response = await fetch("https://www.googleapis.com/oauth2/v3/certs")
//     const { keys } = await response.json()
//     this.logger.info("Found Google keys:", keys)

//     // Process both keys
//     const firstKey = keys[0]
//     const secondKey = keys[1]
//     this.logger.info(
//       `Processing keys with n values: ${firstKey.n.substring(0, 20)}..., ${secondKey.n.substring(
//         0,
//         20,
//       )}...`,
//     )

//     // Get jwk_ids for both keys
//     const first_jwk_id = await publicKeyRegistry.deriveJwkId(
//       Base64.toBytes(firstKey.n),
//       Base64.toBytes(firstKey.e),
//     )
//     const second_jwk_id = await publicKeyRegistry.deriveJwkId(
//       Base64.toBytes(secondKey.n),
//       Base64.toBytes(secondKey.e),
//     )

//     this.logger.info("Derived jwk_ids:", { first_jwk_id, second_jwk_id })

//     // Create array with both hashes
//     const hashFields = [Fr.fromString(first_jwk_id), Fr.fromString(second_jwk_id)]

//     // Update the contract with both key hashes
//     this.logger.info("Updating contract with key hashes:", hashFields)
//     const tx = await this.emailRegistry
//       .withWallet(deployer!)
//       .methods.add_jwk(Fr.fromString(first_jwk_id))
//       .send(options)
//     await tx.wait()
//     this.logger.info(`added first key to contract: ${first_jwk_id}`)
//     this.logger.info("Successfully updated contract with key hashes")

//     //add the second key to the contract
//     const tx2 = await this.emailRegistry
//       .withWallet(deployer!)
//       .methods.add_jwk(Fr.fromString(second_jwk_id))
//       .send(options)
//     await tx2.wait()
//     this.logger.info(`added second key to contract: ${second_jwk_id}`)

//     //send two dummy transactions to update the shared mutable
//     await sendEmptyTxs(deployer!, 2)

//     return {
//       emailRegistryAddress: this.emailRegistry.address,
//       emailRegistry: this.emailRegistry,
//     }
//   }

//   getEmailRegistry() {
//     if (!this.emailRegistry) {
//       throw new Error("Email registry not initialized")
//     }
//     return this.emailRegistry
//   }
// }

// export async function createEmailRegistryDeployer(pxe: PXE) {
//   return new EmailRegistryDeployer(pxe)
// }

// export interface JwtInput {
//   header_and_payload: { storage: number[]; len: number }
//   payload_json: number[]
//   signature_limbs: string[]
//   jwt_iat: number
//   public_key_e: string
//   public_key_limbs: string[]
//   public_key_redc_limbs: string[]
//   jwk_id: `0x${string}`
//   jwt_nonce: number[]
//   email_bytes: Uint8Array
// }

// export async function prepareJwtFromGoogle(
//   jwt: string,
//   publicKeyRegistry: PublicKeyRegistry,
// ): Promise<{ input: JwtInput; subHash: string }> {
//   const [headerBase64Url, payloadBase64Url, signatureBase64Url] = splitJwt(jwt)

//   const header_and_payload = toBoundedVec(
//     Array.from(Bytes.fromString(`${headerBase64Url}.${payloadBase64Url}`)),
//     JWT_HEADER_MAX_LEN + 1 + JWT_PAYLOAD_MAX_LEN,
//   )

//   const payload_json = utils.arrayPadEnd(
//     Array.from(Base64.toBytes(payloadBase64Url)),
//     JWT_PAYLOAD_JSON_MAX_LEN,
//     " ".charCodeAt(0),
//   )

//   const sigHex = Base64.toHex(signatureBase64Url)

//   const signature_limbs = bnToLimbStrArray(sigHex, Hex.size(sigHex) * 8)

//   const jwtDecoded = decodeJwt(jwt)

//   //not passing in the aud and iss, these are hardcoded in the contract.

//   const publicKey = await publicKeyRegistry.getPublicKeyByJwt(jwt)

//   const jwt_iat = jwtDecoded.payload.iat

//   //get the sub for hashing
//   const sub = jwtDecoded.payload.sub
//   const subBytes = Array.from(new TextEncoder().encode(sub))
//   const paddedSubBytes = utils.arrayPadEnd(subBytes, 64, 0)
//   const subFields = bytesToFields(Uint8Array.from(paddedSubBytes))
//   const subHash = await poseidon2Hash(subFields)

//   const jwt_nonce = blockNumberToNoirNonce(jwtDecoded.payload.nonce)

//   const email = jwtDecoded.payload.email
//   const emailBytes = emailToFixedByteArray(email)

//   // Convert Base64 exponent to bigint
//   const eBytes = Base64.toBytes(publicKey.e)
//   const eBigInt = Bytes.toBigInt(eBytes)

//   // Get jwk_id using deriveJwkId
//   const jwk_id = (await publicKeyRegistry.deriveJwkId(
//     Base64.toBytes(publicKey.n),
//     eBytes,
//   )) as `0x${string}`

//   const input = {
//     header_and_payload,
//     payload_json,
//     signature_limbs,
//     jwt_iat,
//     public_key_e: eBigInt.toString(),
//     public_key_limbs: publicKey.limbs.public_key_limbs,
//     public_key_redc_limbs: publicKey.limbs.public_key_redc_limbs,
//     jwk_id,
//     jwt_nonce,
//     email_bytes: emailBytes,
//   }

//   return { input, subHash: subHash.toString() }
// }

// export const sendSubHashToBackend = async (
//   emailHash: string | bigint,
//   subHash: string | bigint,
// ) => {
//   try {
//     // Convert to hex strings if they are BigInts
//     const emailHashHex = typeof emailHash === "bigint" ? "0x" + emailHash.toString(16) : emailHash
//     const subHashHex = typeof subHash === "bigint" ? "0x" + subHash.toString(16) : subHash

//     const response = await fetch(`${BACKEND_URL}/api/email-registry/store-mapping`, {
//       method: "POST",
//       headers: {
//         "Content-Type": "application/json",
//       },
//       body: JSON.stringify({ emailHash: emailHashHex, subHash: subHashHex }),
//     })

//     if (!response.ok) {
//       throw new Error("Failed to store mapping in backend")
//     }
//   } catch (error) {
//     console.error("Failed to store mapping in backend:", error)
//     throw error
//   }
// }

// export const getSubHashFromBackend = async (emailHash: bigint | string): Promise<string> => {
//   try {
//     // Convert emailHash to 0x-prefixed hex string
//     const emailHashHex =
//       typeof emailHash === "bigint"
//         ? "0x" + emailHash.toString(16)
//         : emailHash.toString().toLowerCase().startsWith("0x")
//         ? emailHash.toString().toLowerCase()
//         : "0x" + emailHash.toString().toLowerCase()

//     console.log("Looking up subHash for emailHash:", emailHashHex)

//     const response = await fetch(`${BACKEND_URL}/api/email-registry/get-sub-hash/${emailHashHex}`)

//     if (!response.ok) {
//       throw new Error("Failed to retrieve subHash")
//     }

//     const data = await response.json()
//     return data.subHash
//   } catch (error) {
//     console.error("Failed to retrieve subHash:", error)
//     throw error
//   }
// }

// export const registerEmail = async (
//   emailRegistry: EmailRegistryContract,
//   account: KernelAccountWalletWithKey | AccountWallet,
//   input: any, //TODO: add the type
//   subHash: string,
//   emailRegistryAddress: AztecAddress,
// ) => {
//   try {
//     console.log("Starting email registration...")
//     const walletAddress = account.getAddress().toString()
//     console.log("Account address for registration:", walletAddress)

//     // Send transaction to register email in contract
//     const nonce = Fr.random()
//     const sendOptions: SendMethodOptions = {
//       fee: {
//         gasSettings: GasSettings.default({
//           maxFeesPerGas: await account.getCurrentBaseFees(),
//         }),
//       },
//       nonce: nonce,
//       cancellable: true,
//     }

//     //send the subHash to the backend
//     const emailFields = bytesToFields(input.email_bytes)
//     const preEmailHash = await poseidon2Hash(emailFields)
//     console.log("preEmailHash", preEmailHash)
//     const preEmailHashHex = "0x" + preEmailHash.toString(16)
//     console.log("preEmailHashHex", preEmailHashHex)
//     // await sendSubHashToBackend(preEmailHashHex, subHash)

//     try {
//       const tx = await emailRegistry
//         .withWallet(account)
//         .methods.add_email(input)
//         .send({ ...sendOptions })

//       // Wait for transaction confirmation
//       await tx.wait()

//       return { txHash: await tx.getTxHash() }
//     } catch (error: any) {
//       if (error.message?.includes("authenticator not installed")) {
//         throw new Error(
//           "This account needs to be set up with authentication before registering an email. Please create a new account first.",
//         )
//       }
//       throw error
//     }
//   } catch (error) {
//     console.error("Email registration failed:", error)
//     throw new Error(error instanceof Error ? error.message : "Email registration failed")
//   }
// }

// export const getEmailRegistry = async (
//   pxe: PXE,
//   emailRegistryAddress: AztecAddress,
//   sync?: boolean,
// ): Promise<EmailRegistryContract | undefined> => {
//   try {
//     const deployer = (await getDeployedTestAccountsWallets(pxe))[0]

//     if (emailRegistryAddress && deployer) {
//       try {
//         const emailRegistry = await EmailRegistryContract.at(emailRegistryAddress, deployer)
//         return emailRegistry
//       } catch (error) {
//         console.error("Failed to connect to existing email registry:", error)
//       }
//     }

//     if (sync) {
//       console.log("Sync mode enabled, skipping deployment")
//       return undefined
//     }

//     const emailRegistryDeployer = await createEmailRegistryDeployer(pxe)
//     const { emailRegistry } = await emailRegistryDeployer.deployAndInitialize()
//     return emailRegistry
//   } catch (error) {
//     console.error("Failed to initialize email registry:", error)
//     throw new Error("Failed to initialize email registry")
//   }
// }

// export function paddedByte32(bytes: Uint8Array): Uint8Array {
//   const fixedArray = new Uint8Array(32) // Initializes 64-byte array filled with zeros
//   fixedArray.set(bytes.slice(0, 32)) // Truncate if necessary
//   return fixedArray
// }

// /**
//  * Converts an email string into a fixed 64-byte Uint8Array.
//  * Pads with zeros if shorter, truncates if longer.
//  */
// export function emailToFixedByteArray(email: string): Uint8Array {
//   const encoder = new TextEncoder() // UTF-8 encoder
//   const encoded = encoder.encode(email) // Encode the email (e.g., 23 bytes for "niallcheetham@gmail.com")
//   const fixedArray = new Uint8Array(EMAIL_LEN) // Initializes 64-byte array filled with zeros

//   // Copy the encoded email into the fixed array
//   fixedArray.set(encoded.slice(0, EMAIL_LEN)) // Truncate if necessary
//   return fixedArray
// }

// export function bytesToFields(bytes: Uint8Array): bigint[] {
//   return Array.from(bytes, (byte) => BigInt(byte))
// }

// export const changeEmail = async (
//   emailRegistry: EmailRegistryContract,
//   account: KernelAccountWalletWithKey | AccountWallet,
//   currentEmail: string,
//   emailRegistryAddress: AztecAddress,
//   input: any, // TODO: add type
//   providedSubHash?: string,
// ) => {
//   const emailBytes = emailToFixedByteArray(currentEmail)
//   console.log("old emailBytes: ", emailBytes)
//   const emailFields = bytesToFields(emailBytes)
//   console.log("old emailFields: ", emailFields)
//   const oldPreEmailHash = await poseidon2Hash(emailFields)
//   console.log("oldPreEmailHash: ", oldPreEmailHash)

//   // Always use providedSubHash for old email if available
//   const subHash =
//     providedSubHash || (await getSubHashFromBackend("0x" + oldPreEmailHash.toString(16)))
//   console.log("subHash: ", subHash)
//   const oldEmailHash = await poseidon2Hash([BigInt(subHash), oldPreEmailHash])
//   console.log("oldEmailHash: ", oldEmailHash)

//   try {
//     console.log("Starting email change...")
//     console.log("Account address:", account.getAddress().toString())

//     const nonce = Fr.random()
//     const sendOptions: SendMethodOptions = {
//       fee: {
//         gasSettings: GasSettings.default({
//           maxFeesPerGas: await account.getCurrentBaseFees(),
//         }),
//       },
//       nonce: nonce,
//       cancellable: true,
//     }

//     console.log("Preparing contract call...")
//     const call = emailRegistry.withWallet(account).methods.change_email(oldEmailHash, input)
//     console.log("Contract call details:", {
//       from: account.getAddress().toString(),
//       to: emailRegistry.address.toString(),
//     })

//     console.log("Sending transaction...")
//     const tx = await call.send({ ...sendOptions })
//     const txHash = await tx.getTxHash()
//     console.log("Transaction hash:", txHash)

//     // Wait for transaction to be included in a block
//     console.log("Waiting for transaction confirmation...")
//     await tx.wait()
//     console.log("Transaction confirmed")

//     // Update backend mapping with new email using the same subHash
//     const newEmailFields = bytesToFields(input.email_bytes)
//     const newPreEmailHash = await poseidon2Hash(newEmailFields)
//     const newPreEmailHashHex = "0x" + newPreEmailHash.toString(16)
//     // Use the same subHash for consistency
//     await sendSubHashToBackend(newPreEmailHashHex, subHash)

//     return {
//       txHash,
//     }
//   } catch (error) {
//     console.error("Email change failed:", error)
//     throw new Error(error instanceof Error ? error.message : "Email change failed")
//   }
// }

// /**
//  * Removes an email entry from the registry for a given wallet address
//  */
// export function removeEmailFromRegistry(walletAddress: string, email: string) {
//   const stored = localStorage.getItem(storageKey.emailAccounts)
//   if (!stored) return

//   let emailAccounts: EmailEntry[] = JSON.parse(stored)
//   emailAccounts = emailAccounts.filter((entry) => entry.address !== walletAddress)
//   localStorage.setItem(storageKey.emailAccounts, JSON.stringify(emailAccounts))
// }
