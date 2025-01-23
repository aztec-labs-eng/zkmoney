export const MAX_OWNER_LEN = 5
export const MAX_WITNESS_LEN = 500
export const MAX_INSTALL_KEYS_LEN = 500
export const VALIDATE_SELECTOR = 0xdd0526f3
export const INSTALL_SELECTOR = 0x7b42afcc
export const UNINSTALL_SELECTOR = 0x0d638f30

export const SIGN_KEY_TYPE = {
  ECDSA_K256: 1,
  SCHNORR: 2,
}

// export const IS_INIT_FLAG = {
// 	NOT_INIT: 0,
// 	INIT: 1,
// };

export enum AuthType {
  NULL = 0,
  INIT = 1,
  ROTATE = 2,
  UNINSTALL = 3,
}
