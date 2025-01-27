export const MAX_OWNER_LEN = 5
export const MAX_WITNESS_LEN = 500
export const MAX_INSTALL_KEYS_LEN = 500
export const VALIDATE_SELECTOR = 0xdd0526f3
export const INSTALL_SELECTOR = 0x7b42afcc
export const UNINSTALL_SELECTOR = 0x0d638f30

export enum AUTH_TYPE {
  WEB_AUTHN = 1,
  ECDSA_K256 = 2,
  SCHNORR = 3,
  MULTISIG = 4,
}
export enum AUTH_ACTION_TYPE {
  NULL = 0,
  ROTATE = 1,
  UNINSTALL = 2,
}
