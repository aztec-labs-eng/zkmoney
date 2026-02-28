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
