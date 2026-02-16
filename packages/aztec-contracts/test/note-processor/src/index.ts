/**
 * @aztec/note-processor
 *
 * Private note message processor for Aztec.
 * Decrypts and decodes private note messages outside of Noir circuits.
 */

export { PrivateNoteProcessor } from './private_note_processor.js';
export { deriveAesKeysFromSharedSecret } from './crypto_utils.js';
export { fieldsToBytes, bytesToFields, decodeExpandedMetadata } from './encoding_utils.js';
export * from './types.js';
export * from './constants.js';
