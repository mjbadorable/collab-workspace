// Pure SSRF helpers shared by /api/health-check and unit tests.
// Fails closed: any unparseable or non-global unicast IPv4/IPv6 address is treated as private/reserved.

const ALLOWED_PORTS = new Set(["", "80", "443"]);

export function validateHealthTarget(raw: string | null | undefined): URL | null {
  let target: URL;
  try {
    target = new URL((raw ?? "").trim());
  } catch {
    return null;
  }
  if (target.protocol !== "https:" && target.protocol !== "http:") return null;
  if (target.username || target.password) return null;
  if (!ALLOWED_PORTS.has(target.port)) return null;
  if (!target.hostname) return null;
  return target;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

function isPrivateIpv4Octets([a, b, c, d]: [number, number, number, number]): boolean {
  if (a === 0) return true; // 0.0.0.0/8 ("this" network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 (6to4 relay)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255 broadcast
  void d;
  return false;
}

// Expands any valid IPv6 literal (including "::" compression and embedded dotted IPv4 tail) into 8 16-bit groups.
function expandIpv6(raw: string): number[] | null {
  const withoutZone = raw.split("%")[0].toLowerCase();
  if (!withoutZone || withoutZone.includes(":::")) return null;

  const halves = withoutZone.split("::");
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parsePart(halves[0]);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;

  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function groupsToIpv4(hi: number, lo: number): [number, number, number, number] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

export function isPrivateOrReservedIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, "");
  if (!ip) return true;

  if (!ip.includes(":")) {
    const v4 = parseIpv4(ip);
    return !v4 || isPrivateIpv4Octets(v4);
  }

  const g = expandIpv6(ip);
  if (!g) return true;

  const firstFiveZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
  // :: (unspecified) and ::1 (loopback) and legacy IPv4-compatible ::/96
  if (firstFiveZero && g[5] === 0) {
    if (g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
    return isPrivateIpv4Octets(groupsToIpv4(g[6], g[7]));
  }
  // IPv4-mapped ::ffff:0:0/96 (covers both ::ffff:127.0.0.1 and canonical hex ::ffff:7f00:1)
  if (firstFiveZero && g[5] === 0xffff) {
    return isPrivateIpv4Octets(groupsToIpv4(g[6], g[7]));
  }
  // IPv4-translated ::ffff:0:0:0/96
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    return isPrivateIpv4Octets(groupsToIpv4(g[6], g[7]));
  }
  // NAT64 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b) return true;
  // Discard-only 100::/64
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // Teredo 2001::/32 and documentation 2001:db8::/32
  if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0db8)) return true;
  // 6to4 2002::/16 — inspect embedded IPv4
  if (g[0] === 0x2002) {
    return isPrivateIpv4Octets(groupsToIpv4(g[1], g[2]));
  }
  // Unique local fc00::/7 (fc00..fdff)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10 (fe80..febf)
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // Deprecated site-local fec0::/10 (fec0..feff)
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;

  return false;
}
