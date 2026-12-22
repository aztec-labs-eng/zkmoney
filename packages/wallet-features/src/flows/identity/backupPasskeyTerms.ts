export interface BackupPasskeyTerms {}
type PickerOptions = { options: readonly { id: BackupAddChoice }[]; selected: BackupAddChoice }
export type BackupAddChoice = BackupPasskeyTerms extends { choice: infer C extends string }
  ? C
  : string
export type BackupAddOptions = BackupPasskeyTerms extends { options: infer O extends PickerOptions }
  ? O
  : PickerOptions
export type BackupDevice = BackupPasskeyTerms extends { device: infer D extends object }
  ? D
  : object
