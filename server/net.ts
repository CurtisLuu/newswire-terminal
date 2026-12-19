import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const USER_AGENT = "Mozilla/5.0 (compatible; NewswireTerminal/0.1; news reader)";

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) blocked.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const)
  blocked.addSubnet(net, bits, "ipv6");

export const isPrivateAddress = (ip: string) => blocked.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");

/** Feed and article URLs come from feeds, users and agents, so none may reach the local network. */
export async function assertPublicUrl(raw: string): Promise<URL> {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https URLs are allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error("That address is on a private network");
  return url;
}

export interface Fetched {
  status: number;
  text: string;
  headers: Headers;
  url: string;
}

export async function fetchText(
  raw: string,
  { headers = {}, timeout = 15_000, maxBytes = 5_000_000 }: { headers?: Record<string, string>; timeout?: number; maxBytes?: number } = {},
): Promise<Fetched> {
  const signal = AbortSignal.timeout(timeout);
  let target = raw;
  for (let hop = 0; hop < 6; hop++) {
    const url = await assertPublicUrl(target);
    const res = await fetch(url, {
      headers: { "user-agent": USER_AGENT, "accept-language": "en", ...headers },
      redirect: "manual",
      signal,
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      target = new URL(location, url).href;
      continue;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size > maxBytes) throw new Error("Response is too large");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const charset =
      /charset=["']?([\w-]+)/i.exec(res.headers.get("content-type") ?? "")?.[1] ??
      /^<\?xml[^>]*encoding=["']([\w-]+)/i.exec(bytes.subarray(0, 200).toString("latin1"))?.[1] ??
      "utf-8";
    let text: string;
    try {
      text = new TextDecoder(charset).decode(bytes);
    } catch {
      text = bytes.toString("utf8");
    }
    return { status: res.status, text, headers: res.headers, url: url.href };
  }
  throw new Error("Too many redirects");
}

export const errorMessage = (e: unknown) => {
  if (!(e instanceof Error)) return String(e);
  if (e.name === "TimeoutError") return "Timed out";
  const cause = e.cause instanceof Error ? `: ${e.cause.message}` : "";
  return e.message + cause;
};
