export interface RateLimiter {
  allow(clientIp: string, nameHash: string): boolean | Promise<boolean>;
}
