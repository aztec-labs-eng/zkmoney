/**
 * Constants for private note message processing.
 * These values mirror the constants defined in aztec-nr.
 */

/** Number of fields in a message ciphertext (from encoding.nr:11) */
export const MESSAGE_CIPHERTEXT_LEN = 17

/** Number of fields in a decrypted message plaintext (from encoding.nr:30) */
export const MESSAGE_PLAINTEXT_LEN = 14

/** Message type ID for private notes (from msg_type.nr:1) */
export const PRIVATE_NOTE_MSG_TYPE_ID = 0n

/** Size of the encrypted header in bytes (from encoding.nr:15) */
export const HEADER_CIPHERTEXT_SIZE_IN_BYTES = 16

/** Number of fields for expanded metadata (from encoding.nr:32) */
export const MESSAGE_EXPANDED_METADATA_LEN = 1

/** Maximum length of message content in fields (from encoding.nr:56) */
export const MAX_MESSAGE_CONTENT_LEN = MESSAGE_PLAINTEXT_LEN - MESSAGE_EXPANDED_METADATA_LEN

/** Size of ephemeral public key x-coordinate in fields (from encoding.nr:17) */
export const EPH_PK_X_SIZE_IN_FIELDS = 1

/** Size of ephemeral public key sign byte in bytes (from encoding.nr:18) */
export const EPH_PK_SIGN_BYTE_SIZE_IN_BYTES = 1

/** Poseidon2 generator index for symmetric key derivation (from protocol_types/constants) */
export const GENERATOR_INDEX__SYMMETRIC_KEY = 4

/** Poseidon2 generator index for symmetric key derivation (second hash) (from protocol_types/constants) */
export const GENERATOR_INDEX__SYMMETRIC_KEY_2 = 5

/** Index of owner field in private note message content (from private_notes.nr:17) */
export const PRIVATE_NOTE_MSG_CONTENT_OWNER_INDEX = 0

/** Index of storage slot field in private note message content (from private_notes.nr:18) */
export const PRIVATE_NOTE_MSG_CONTENT_STORAGE_SLOT_INDEX = 1

/** Index of randomness field in private note message content (from private_notes.nr:19) */
export const PRIVATE_NOTE_MSG_CONTENT_RANDOMNESS_INDEX = 2

/** Number of non-note fields in private note message content (from private_notes.nr:16) */
export const PRIVATE_NOTE_MSG_CONTENT_NON_NOTE_FIELDS_LEN = 3
