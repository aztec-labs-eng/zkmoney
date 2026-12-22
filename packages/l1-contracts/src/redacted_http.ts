import { type HttpTransport, type HttpTransportConfig, http } from 'viem';

export function redactedHttp(url: string, config?: HttpTransportConfig): HttpTransport {
  const transport = http(url, config);
  const secrets = secretForms(url);
  if (secrets.length === 0) {
    return transport;
  }
  const redacted = `${new URL(url).origin}/<redacted>`;
  return params => {
    const inner = transport(params);
    const request: typeof inner.request = async (args, options) => {
      try {
        return await inner.request(args, options);
      } catch (err) {
        redactErrorChain(err, secrets, redacted);
        throw err;
      }
    };
    return { ...inner, request };
  };
}

function secretForms(url: string): string[] {
  const parsed = new URL(url);
  if (parsed.username === '' && parsed.password === '' && parsed.search === '' && parsed.pathname === '/') {
    return [];
  }
  return [...new Set([url, parsed.href])].sort((a, b) => b.length - a.length);
}

function redactErrorChain(err: unknown, secrets: string[], redacted: string): void {
  const seen = new Set<unknown>();
  let current = err;
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    const fields = current as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.getOwnPropertyNames(current), 'message', 'stack'])) {
      const value = fields[key];
      if (typeof value === 'string') {
        fields[key] = redact(value, secrets, redacted);
      } else if (Array.isArray(value)) {
        fields[key] = value.map(item => (typeof item === 'string' ? redact(item, secrets, redacted) : item));
      }
    }
    current = current.cause;
  }
}

function redact(text: string, secrets: string[], redacted: string): string {
  return secrets.reduce((acc, secret) => acc.split(secret).join(redacted), text);
}
