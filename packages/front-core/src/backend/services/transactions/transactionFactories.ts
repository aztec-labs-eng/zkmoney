import {
  Transaction,
  TokenInTxService,
  TokenAction,
  FaucetAction,
  EmailPaymentAction,
  EmailRegistryAction,
  TokenTransaction,
  FaucetTransaction,
  EmailPaymentTransaction,
  EmailRegistryTransaction,
  AccountCreationTransaction,
  AccountCreationAction,
  AccountActions,
} from "src/types"
import { TOKEN_ACTIONS, TRANSACTION_ACTIONS, LOG_PREFIX } from "./constants"

export enum ACTION {
  action = "action",
  email = "emailRegistryAction",
  emailPayment = "emailPaymentAction",
}

// Define a discriminated union of all params variants
type TxParams =
  | ({ action: AccountCreationAction } & Partial<AccountCreationTransaction>)
  | ({ action: TokenAction } & Partial<TokenTransaction>)
  | ({ action: FaucetAction } & Partial<FaucetTransaction>)
  | ({ emailPaymentAction: EmailPaymentAction } & Partial<EmailPaymentTransaction>)
  | ({ emailRegistryAction: EmailRegistryAction } & Partial<EmailRegistryTransaction>)

// Type guards and factories for each transaction type

// Account Creation
const isAccountCreation = (
  params: Partial<TxParams>,
): params is Partial<AccountCreationTransaction> => {
  return (
    ACTION.action in params &&
    (params.action === AccountActions.CREATE_ACCOUNT ||
      params.action === AccountActions.IMPORT_ACCOUNT)
  )
}

function makeAccountCreation(
  params: Partial<AccountCreationTransaction>,
): AccountCreationTransaction {
  return {
    ...params,
    action: params.action as AccountCreationAction,
  } as AccountCreationTransaction
}

// Token Transaction
const isTokenTx = (params: Partial<TxParams>): params is Partial<TokenTransaction> => {
  return (
    ACTION.action in params &&
    typeof params.action === "string" &&
    params.action === TOKEN_ACTIONS.SEND
  )
}

function makeTokenTx(params: Partial<TokenTransaction>): TokenTransaction {
  if (!params.token) {
    console.error(`${LOG_PREFIX} Token transaction missing token object`)
    throw new Error("Token transaction requires a token object")
  }
  return {
    ...params,
    action: params.action as TokenAction,
    token: params.token as TokenInTxService,
  } as TokenTransaction
}

// Faucet Transaction
const isFaucetTx = (params: Partial<TxParams>): params is Partial<FaucetTransaction> => {
  return ACTION.action in params && params.action === TRANSACTION_ACTIONS.FAUCET
}

function makeFaucetTx(params: Partial<FaucetTransaction>): FaucetTransaction {
  if (!params.token) {
    console.error(`${LOG_PREFIX} Faucet transaction missing token object`)
    throw new Error("Faucet transaction requires a token object")
  }
  return {
    ...params,
    action: TRANSACTION_ACTIONS.FAUCET as FaucetAction,
    token: params.token as TokenInTxService,
  } as FaucetTransaction
}

// Email Payment Transaction
const isEmailPayment = (params: Partial<TxParams>): params is Partial<EmailPaymentTransaction> => {
  return ACTION.emailPayment in params
}

function makeEmailPayment(params: Partial<EmailPaymentTransaction>): EmailPaymentTransaction {
  return {
    ...params,
    action: params.emailPaymentAction as EmailPaymentAction,
    emailPaymentAction: params.emailPaymentAction,
  } as EmailPaymentTransaction
}

// Email Registry Transaction
const isEmailRegistry = (
  params: Partial<TxParams>,
): params is Partial<EmailRegistryTransaction> => {
  return ACTION.email in params
}

function makeEmailRegistry(params: Partial<EmailRegistryTransaction>): EmailRegistryTransaction {
  return {
    ...params,
    emailRegistryAction: params.emailRegistryAction,
  } as EmailRegistryTransaction
}

// Factory interface
interface TransactionFactory {
  guard: (params: Partial<TxParams>) => boolean
  maker: (params: any) => Transaction
}

// Collect all factories
export const transactionFactories: TransactionFactory[] = [
  { guard: isAccountCreation, maker: makeAccountCreation },
  { guard: isTokenTx, maker: makeTokenTx },
  { guard: isFaucetTx, maker: makeFaucetTx },
  { guard: isEmailPayment, maker: makeEmailPayment },
  { guard: isEmailRegistry, maker: makeEmailRegistry },
]

// Main factory function
export function createTransactionObject(params: Partial<TxParams>): Transaction | undefined {
  for (const { guard, maker } of transactionFactories) {
    if (guard(params)) {
      return maker(params)
    }
  }

  console.error(`${LOG_PREFIX} Could not classify transaction`, params)
  return undefined
}
