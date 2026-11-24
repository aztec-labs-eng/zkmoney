/** Where an account donates on a link's `code`, opening on `dollars` whole dollars. */
export const donateGivePath = (code: string, dollars?: bigint): string =>
  `/d/${code}/give${dollars ? `?amount=${dollars}` : ""}`
