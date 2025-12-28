export const CONTRACT_SERVICE_VERSION = "0.5.0"
export const networks = ["testnet", "sandbox"]

export const DEFAULT_CONTRACTS = {
  obsidionAccount: "obsidionAccount",
  obsidionDeployerFPC: "obsidionDeployerFPC",
  webauthnModule: "webauthnModule",
  devModule: "devModule",
  ecdsaK256Module: "ecdsaK256Module",
  mpkJwtRecoveryModule: "mpkJwtRecoveryModule",
  emailRegistry: "emailRegistry",
  identityRegistry: "identityRegistry",
  WETH: "WETH",
  DAI: "DAI",
  USDC: "USDC",
  tokenDripper: "tokenDripper",
  accountEscrow: "accountEscrow",
  sponsorFPC: "sponsorFPC",
  fpcContract: "fpcContract",
} as const

export const DEFAULT_CONTRACTS_NAME = [
  DEFAULT_CONTRACTS.obsidionAccount,
  DEFAULT_CONTRACTS.obsidionDeployerFPC,
  DEFAULT_CONTRACTS.webauthnModule,
  DEFAULT_CONTRACTS.devModule,
  DEFAULT_CONTRACTS.ecdsaK256Module,
  DEFAULT_CONTRACTS.mpkJwtRecoveryModule,
  DEFAULT_CONTRACTS.emailRegistry,
  DEFAULT_CONTRACTS.identityRegistry,
  DEFAULT_CONTRACTS.WETH,
  DEFAULT_CONTRACTS.DAI,
  DEFAULT_CONTRACTS.USDC,
  DEFAULT_CONTRACTS.tokenDripper,
  DEFAULT_CONTRACTS.accountEscrow,
  DEFAULT_CONTRACTS.sponsorFPC,
  DEFAULT_CONTRACTS.fpcContract,
] as const

export const MYSC_CONTRACTS_DATA = {
  obsidionDeployerFPCSigningKey: "obsidionDeployerFPCSigningKey",
  burnerContract: "burnerContract",
} as const
