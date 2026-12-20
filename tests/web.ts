// A real server on a free port and a tiny cookie-keeping browser, for the dashboard tests.
import type { AddressInfo } from "node:net";
import { afterEach } from "vitest";
import { createServer } from "../src/server.js";
import type { setup } from "./helpers.js";

const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

export async function start(s: ReturnType<typeof setup>) {
  const server = createServer(s.ctx).listen(0);
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A tiny browser: keeps cookies, follows redirects, and fills in the page's CSRF field. */
export function browser(base: string) {
  const jar = new Map<string, string>();
  let lastHtml = "";
  const go = async (path: string, init: RequestInit = {}): Promise<{ status: number; url: string; html: string }> => {
    let url = new URL(path, base).toString();
    let res = await fetch(url, { ...init, redirect: "manual", headers: { ...(init.headers ?? {}), cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (let hops = 0; ; hops++) {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(";");
        const [k, v] = pair.split("=");
        if (/Max-Age=0/.test(c)) jar.delete(k); else jar.set(k, v);
      }
      if (res.status !== 303 || hops > 5) break;
      url = new URL(res.headers.get("location")!, url).toString();
      res = await fetch(url, { redirect: "manual", headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    }
    lastHtml = await res.text();
    return { status: res.status, url, html: lastHtml };
  };
  const csrf = () => /name="csrf" value="([^"]+)"/.exec(lastHtml)?.[1] ?? "";
  return {
    jar,
    get: (path: string) => go(path),
    post: (path: string, fields: Record<string, string>, withCsrf = true) =>
      go(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...(withCsrf ? { csrf: csrf() } : {}), ...fields }).toString() }),
  };
}

