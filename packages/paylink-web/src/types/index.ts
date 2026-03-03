export type BindToType = "x-username" | "email"

export type ExpirationOption = "1 day" | "3 days" | "7 days" | "14 days" | "30 days"

export interface SendFormState {
  amount: string
  currency: string
  reference: string
  protectionEnabled: boolean
  bindTo: BindToType
  bindValue: string
  expiration: ExpirationOption
}

export type PaylinkStatus = "pending" | "claimed" | "expired"

export interface PaylinkRecord {
  id: string
  paylinkUrl: string
  displayUrl: string
  createdAt: number
  amount: string
  currency: string
  status: PaylinkStatus
  expiration?: number
  paylinkType?: string
}
