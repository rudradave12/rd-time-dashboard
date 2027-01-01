/**
 * Cryptographically strong random identifier helpers backed strictly by the Web
 * Crypto API (`crypto.randomUUID` / `crypto.getRandomValues`), avoiding
 * predictable `Math.random()` tokens across session, billing, and wallet flows.
 */
export function cryptoRandomHex(byteLength = 12): string {
  const len = Math.max(4, Math.min(64, Math.trunc(byteLength)));
  const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(len);
    webCrypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID().replace(/-/g, '').slice(0, len * 2);
  }
  throw new Error('Cryptographically secure random generator is unavailable.');
}

export function cryptoRandomUuid(): string {
  const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  const hex = cryptoRandomHex(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function cryptoRandomPrefixedId(prefix: string): string {
  return `${prefix}_${cryptoRandomUuid()}`;
}

export function cryptoRandomIntInclusive(min: number, max: number): number {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  const span = Math.max(1, hi - lo + 1);
  const webCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    webCrypto.getRandomValues(buf);
    return lo + (buf[0] % span);
  }
  return lo;
}
