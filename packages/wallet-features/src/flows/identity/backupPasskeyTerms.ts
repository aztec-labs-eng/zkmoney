/**
 * What the front's backup picker names, by declaration merging: its places, its options and its read
 * of the device. The web declares them from its passkey policy, so the features name no browser.
 */
export interface BackupPasskeyTerms {}
type PickerOptions = { options: readonly { id: BackupAddChoice }[]; selected: BackupAddChoice }
/** A place the picker offers for the backup passkey. */
export type BackupAddChoice = BackupPasskeyTerms extends { choice: infer C extends string }
  ? C
  : string
/** The picker's places, and the one it opens on. */
export type BackupAddOptions = BackupPasskeyTerms extends { options: infer O extends PickerOptions }
  ? O
  : PickerOptions
/** The front's read of the device the add runs on. */
export type BackupDevice = BackupPasskeyTerms extends { device: infer D extends object }
  ? D
  : object
