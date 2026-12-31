/**
 * @fileoverview Is this an address on the open internet, over https?
 *
 * A picture's address comes from whoever posted it. One that points into the
 * reader's own network (their router, a printer, a service on this computer)
 * would make their browser knock there; plain http lets anyone on the way read
 * and change it. Neither is ever loaded, also not after a tap.
 */
export function isPublicHttps(address: string | undefined): address is string {
  let url: URL;
  try {
    url = new URL(address?.trim() ?? '');
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  // The browser has already turned 2130706433 or 0x7f.1 into 127.0.0.1.
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  // No bare IPv6: too many ways to write a local one, and no picture host uses it.
  if (host.startsWith('[') || !host.includes('.')) return false;
  return !/(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|home\.arpa)$/.test(host);
}
