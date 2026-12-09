export function parsePlaygroundRelayerNode(value, modes) {
  if (!['l1-operations', 'l1-operations,fpc-funding'].includes(modes)) {
    throw new Error('Invalid playground relayer mode set');
  }
  let config, url;
  try {
    config = JSON.parse(value);
    url = new URL(config.url);
  } catch {
    throw new Error('Invalid playground relayer node setting');
  }
  if (typeof config.url !== 'string' || url.protocol !== 'https:' || url.username || url.password ||
      url.href.includes('?') || url.href.includes('#') || typeof config.apiKey !== 'string' ||
      !/^[!-~]+$/.test(config.apiKey)) {
    throw new Error('Playground relayer node requires a credential-free HTTPS URL and an API key');
  }
  return { url: url.href, apiKey: config.apiKey };
}
