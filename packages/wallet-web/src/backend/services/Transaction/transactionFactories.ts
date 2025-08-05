import {
  Transaction,
  TokenInTxService,
  TokenAction,
  FaucetAction,
  EmailPaymentAction,
  EmailRegistryAction,
  IdentityRegistryAction,
  TokenTransaction,
  FaucetTransaction,
  EmailPaymentTransaction,
  EmailRegistryTransaction,
  IdentityRegistryTransaction,
  AccountCreationTransaction,
  AccountCreationAction,
} from "src/types"
import { AccountActions } from "src/types/account"
import { TOKEN_ACTIONS, TRANSACTION_ACTIONS, LOG_PREFIX } from "src/backend/services/constants"

export enum ACTION {
  action = "action",
  email = "emailRegistryAction",
  emailPayment = "emailPaymentAction",
  identity = "identityRegistryAction",
}

// Define a discriminated union of all params variants
type TxParams =
  | ({ action: AccountCreationAction } & Partial<AccountCreationTransaction>)
  | ({ action: TokenAction } & Partial<TokenTransaction>)
  | ({ action: FaucetAction } & Partial<FaucetTransaction>)
  | ({ emailPaymentAction: EmailPaymentAction } & Partial<EmailPaymentTransaction>)
  | ({ emailRegistryAction: EmailRegistryAction } & Partial<EmailRegistryTransaction>)
  | ({ identityRegistryAction: IdentityRegistryAction } & Partial<IdentityRegistryTransaction>)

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
const tokenActionsSet = new Set<string>([
  TOKEN_ACTIONS.SEND,
  TOKEN_ACTIONS.SHIELD,
  TOKEN_ACTIONS.UNSHIELD,
  TOKEN_ACTIONS.REDEEM,
  TOKEN_ACTIONS.MINT,
  TOKEN_ACTIONS.BURN,
])

const isTokenTx = (params: Partial<TxParams>): params is Partial<TokenTransaction> => {
  return (
    ACTION.action in params &&
    typeof params.action === "string" &&
    tokenActionsSet.has(params.action)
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

// Identity Registry Transaction
const isIdentityRegistry = (
  params: Partial<TxParams>,
): params is Partial<IdentityRegistryTransaction> => {
  return ACTION.identity in params
}

function makeIdentityRegistry(
  params: Partial<IdentityRegistryTransaction>,
): IdentityRegistryTransaction {
  return {
    ...params,
    identityRegistryAction: params.identityRegistryAction,
  } as IdentityRegistryTransaction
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
  { guard: isIdentityRegistry, maker: makeIdentityRegistry },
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
