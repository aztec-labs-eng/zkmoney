import type { Fr } from '@aztec/foundation/curves/bn254';
import type { AztecAddress } from '@aztec/stdlib/aztec-address';

/**
 * Decoded private note data extracted from a message.
 * Corresponds to the structure in private_notes.nr.
 */
export interface PrivateNoteData {
  /** The type ID of the note (from msg_metadata) */
  noteTypeId: bigint;

  /** The owner address of the note */
  owner: AztecAddress;

  /** The storage slot where this note is stored */
  storageSlot: Fr;

  /** Random value used for note encryption and hashing */
  randomness: Fr;

  /** The packed note content (remaining fields after owner, storage_slot, randomness) */
  packedNote: Fr[];
}

/**
 * AES-128-CBC key material derived from ECDH shared secret.
 * Contains separate key/IV pairs for body and header encryption.
 */
export interface AesKeys {
  /** 128-bit symmetric key for body encryption */
  bodySym: Uint8Array;

  /** 128-bit initialization vector for body encryption */
  bodyIv: Uint8Array;

  /** 128-bit symmetric key for header encryption */
  headerSym: Uint8Array;

  /** 128-bit initialization vector for header encryption */
  headerIv: Uint8Array;
}

/**
 * Message context containing transaction information needed for processing.
 * Corresponds to MessageContext in message_context.nr.
 */
export interface MessageContext {
  /** Hash of the transaction containing this message */
  txHash: Fr;

  /** List of unique note hashes in the transaction */
  uniqueNoteHashesInTx: Fr[];

  /** First nullifier in the transaction (used for nonce derivation) */
  firstNullifierInTx: Fr;

  /** Address of the message recipient */
  recipient: AztecAddress;
}
