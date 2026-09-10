/** Public recovery coordinates. Never contains source keys or a destination message secret. */
export interface MigrationFundingBatch {
  binding: string
  recipient: string
  amount: string
  /** What the source withholds before the recipient: relayer tip plus any source funding cut. */
  exitFee: string
  fromBlock: string
  burnTx?: string
  broadcastTx?: string
  day?: number
  nonce?: number
  received?: boolean
  /** Source generation identifiers, never note preimages or keys. */
  sourceSelection?: string[]
}
