import { Aes128 } from "@aztec/foundation/crypto/aes128"
import { Fr } from "@aztec/foundation/curves/bn254"
import { Point } from "@aztec/foundation/curves/grumpkin"
import type { Fieldable } from "@aztec/foundation/serialize"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

import {
  HEADER_CIPHERTEXT_SIZE_IN_BYTES,
  MESSAGE_CIPHERTEXT_LEN,
  PRIVATE_NOTE_MSG_CONTENT_OWNER_INDEX,
  PRIVATE_NOTE_MSG_CONTENT_RANDOMNESS_INDEX,
  PRIVATE_NOTE_MSG_CONTENT_STORAGE_SLOT_INDEX,
  PRIVATE_NOTE_MSG_CONTENT_NON_NOTE_FIELDS_LEN,
  PRIVATE_NOTE_MSG_TYPE_ID,
} from "./constants.js"
import { deriveAesKeysFromSharedSecret } from "./crypto_utils.js"
import { bytesToFields, decodeExpandedMetadata, fieldsToBytes } from "./encoding_utils.js"
import type { MessageContext, PrivateNoteData } from "./types.js"
import { Grumpkin } from "@aztec/foundation/crypto/grumpkin"
import { Fq } from "@aztec/foundation/curves/bn254"

/**
 * Processor for decrypting and decoding private note messages in Aztec.
 *
 * This class handles the complete flow of processing an encrypted private note message:
 * 1. Decrypt the AES-128-CBC encrypted ciphertext using ECDH-derived keys
 * 2. Decode the plaintext to extract note metadata and content
 *
 * The implementation mirrors the Noir code in aztec-nr/aztec/src/messages/discovery/process_message.nr
 * and related files, but executes in TypeScript/Rust instead of in a Noir circuit.
 *
 * @example
 * ```typescript
 * const processor = new PrivateNoteProcessor();
 * const noteData = await processor.processMessage(messageCiphertext, messageContext);
 * if (noteData) {
 *   console.log('Note type:', noteData.noteTypeId);
 *   console.log('Owner:', noteData.owner.toString());
 *   console.log('Storage slot:', noteData.storageSlot.toString());
 * }
 * ```
 */
export class PrivateNoteProcessor {
  constructor(private readonly aes: Aes128 = new Aes128()) {}

  /**
   * Process a private note message by decrypting and decoding it.
   *
   * @param messageCiphertext - The encrypted message as an array of fields (17 fields)
   * @param messageContext - Context containing transaction info, recipient address, and address secret key
   * @returns Decoded private note data, or null if decryption failed
   * @throws If the ciphertext length is invalid
   */
  async processMessage(
    messageCiphertext: Fieldable[],
    messageContext: MessageContext,
    addressSecret: Fr,
  ): Promise<PrivateNoteData | null> {
    // Convert Fieldable inputs to Fr
    // const ciphertext = messageCiphertext.map((f) => (f instanceof Fr ? f : Fr.fromField(f)))
    const ciphertext = messageCiphertext as Fr[] // assume it is correct type

    // Validate input length
    if (ciphertext.length !== MESSAGE_CIPHERTEXT_LEN) {
      throw new Error(
        `Invalid ciphertext length. Expected ${MESSAGE_CIPHERTEXT_LEN} fields, got ${ciphertext.length}`,
      )
    }

    // Step 1: Decrypt the ciphertext
    const plaintext = await this.decrypt(ciphertext, addressSecret)
    if (!plaintext) {
      return null // Decryption failed (e.g., invalid ephemeral key)
    }

    // Step 2: Decode the plaintext to extract note data
    return this.decode(plaintext)
  }

  /**
   * Decrypt an encrypted private note message.
   *
   * Based on aes128.nr:342-403 (AES128::decrypt) and shared_secret.nr:16-18 (get_shared_secret)
   *
   * @param ciphertext - The encrypted message (17 fields)
   * @param addressSecretKey - The address secret key (ivsk + h) for deriving the shared secret
   * @returns Decrypted plaintext as fields, or null if decryption failed
   */
  private async decrypt(ciphertext: Fr[], addressSecretKey: Fr): Promise<Fr[] | null> {
    // Extract ephemeral public key x-coordinate (first field)
    const ephPkX = ciphertext[0]

    const bigintAddressSecret = addressSecretKey.toBigInt()
    const addressString = bigintAddressSecret.toString()

    // TODO: There is no way this works lol

    const fqAddressSecret = Fq.fromString(addressString)

    // Convert remaining fields to bytes (16 fields * 31 bytes/field = 496 bytes)
    const ciphertextBytes = fieldsToBytes(ciphertext.slice(1))

    // First byte is the ephemeral public key sign
    const ephPkSignByte = ciphertextBytes[0]
    const ephPkSign = ephPkSignByte !== 0

    // Reconstruct ephemeral public key from x-coordinate and sign
    let ephPk: Point
    try {
      ephPk = await Point.fromXAndSign(ephPkX, ephPkSign)
    } catch (e) {
      // x-coordinate is not on the Grumpkin curve - invalid ciphertext
      return null
    }

    // Derive shared secret: S = addressSecret * ephPk
    // This matches the Noir oracle: S = (ivsk + h) * ephPk
    const sharedSecret = await Grumpkin.mul(ephPk, fqAddressSecret)

    // Derive AES keys from the shared secret using Poseidon2
    const { bodySym, bodyIv, headerSym, headerIv } = await deriveAesKeysFromSharedSecret(
      sharedSecret,
    )

    // Decrypt header (16 bytes starting at byte 1)
    const headerStart = 1 // Skip ephPkSignByte
    const headerCiphertext = ciphertextBytes.subarray(
      headerStart,
      headerStart + HEADER_CIPHERTEXT_SIZE_IN_BYTES,
    )

    const headerPlaintext = await this.aes.decryptBufferCBC(headerCiphertext, headerIv, headerSym)

    // Extract body ciphertext length from header (2 bytes, big-endian)
    const bodyCiphertextLength = (headerPlaintext[0] << 8) | headerPlaintext[1]

    // Decrypt body (starts after header)
    const bodyStart = headerStart + HEADER_CIPHERTEXT_SIZE_IN_BYTES
    const bodyCiphertext = ciphertextBytes.subarray(bodyStart, bodyStart + bodyCiphertextLength)

    const bodyPlaintext = await this.aes.decryptBufferCBC(bodyCiphertext, bodyIv, bodySym)

    // Convert decrypted bytes back to fields (32 bytes per field)
    return bytesToFields(bodyPlaintext)
  }

  /**
   * Decode a decrypted private note message plaintext.
   *
   * Based on:
   * - encoding.nr:98-118 (decode_message)
   * - private_notes.nr:102-127 (decode_private_note_msg)
   *
   * @param plaintext - The decrypted message plaintext
   * @returns Decoded private note data
   * @throws If the message type is not a private note
   */
  private decode(plaintext: Fr[]): PrivateNoteData {
    // Field 0 contains the expanded metadata: (msg_type_id << 64) | note_type_id
    const expandedMetadata = plaintext[0].toBigInt()
    const [msgTypeId, noteTypeId] = decodeExpandedMetadata(expandedMetadata)

    // Verify this is a private note message
    if (msgTypeId !== PRIVATE_NOTE_MSG_TYPE_ID) {
      throw new Error(
        `Expected private note message (type ${PRIVATE_NOTE_MSG_TYPE_ID}), got type ${msgTypeId}`,
      )
    }

    // Extract note fields from message content (fields 1+)
    // Message content layout: [owner, storage_slot, randomness, ...packed_note]
    const messageContent = plaintext.slice(1)

    const owner = AztecAddress.fromField(messageContent[PRIVATE_NOTE_MSG_CONTENT_OWNER_INDEX])
    const storageSlot = messageContent[PRIVATE_NOTE_MSG_CONTENT_STORAGE_SLOT_INDEX]
    const randomness = messageContent[PRIVATE_NOTE_MSG_CONTENT_RANDOMNESS_INDEX]

    // Remaining fields are the packed note content
    const packedNote = messageContent.slice(PRIVATE_NOTE_MSG_CONTENT_NON_NOTE_FIELDS_LEN)

    return {
      noteTypeId,
      owner,
      storageSlot,
      randomness,
      packedNote,
    }
  }
}
