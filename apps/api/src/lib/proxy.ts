/** Fastify's trustProxy from TRUST_PROXY: a hop count trusts that many proxies nearest the server (hop 0 is the socket peer). */
export function trustProxyOption(value: number | string[] | false): string[] | boolean | ((address: string, hop: number) => boolean) {
  return typeof value === 'number' ? (_address, hop) => hop < value : value;
}
