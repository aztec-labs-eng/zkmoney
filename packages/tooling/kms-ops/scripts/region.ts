export function resolveKmsRegion(keyId: string): string {
  return process.env.AWS_REGION ?? /^arn:aws:kms:([a-z0-9-]+):/.exec(keyId)?.[1] ?? "eu-west-2"
}
