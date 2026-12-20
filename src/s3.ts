// Minimal S3-compatible upload (Cloudflare R2, Amazon S3, Backblaze B2, ...) with AWS Signature
// Version 4, so backups need no extra package. Only PUT of one object is needed.
import crypto from "node:crypto";

export interface S3Target {
  /** Base URL including the bucket, e.g. https://<account>.r2.cloudflarestorage.com/clinic-backups
   *  or https://my-bucket.s3.ap-south-1.amazonaws.com */
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const sha256Hex = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding of each path segment, as S3 expects (slashes kept). */
export function encodePath(path: string): string {
  return path.split("/").map((seg) =>
    encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
}

/**
 * Signs a request with AWS Signature Version 4 for S3. `headers` are extra headers to sign
 * (lower-case names); host, x-amz-date and x-amz-content-sha256 are added. Returns all headers to send.
 */
export function signS3(opts: {
  method: string; url: string; headers?: Record<string, string>; payloadHash: string;
  region: string; accessKeyId: string; secretAccessKey: string; now: Date;
}): Record<string, string> {
  const u = new URL(opts.url);
  const amzDate = opts.now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(opts.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: u.host,
    "x-amz-content-sha256": opts.payloadHash,
    "x-amz-date": amzDate,
  };
  const names = Object.keys(headers).sort();
  const query = [...u.searchParams].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  const canonical = [
    opts.method, encodePath(decodeURIComponent(u.pathname)) || "/", query,
    names.map((n) => `${n}:${headers[n]}\n`).join(""), names.join(";"), opts.payloadHash,
  ].join("\n");
  const scope = `${day}/${opts.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${opts.secretAccessKey}`, day), opts.region), "s3"), "aws4_request");
  const signature = crypto.createHmac("sha256", key).update(toSign).digest("hex");
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
  };
}

/** Uploads one object. Throws with the service's message on failure. */
export async function putObject(target: S3Target, key: string, body: Buffer, opts: { fetch?: typeof fetch; now?: Date } = {}) {
  const url = `${target.url.replace(/\/$/, "")}/${encodePath(key)}`;
  const headers = signS3({
    method: "PUT", url, headers: { "content-type": "application/octet-stream" }, payloadHash: sha256Hex(body),
    region: target.region, accessKeyId: target.accessKeyId, secretAccessKey: target.secretAccessKey, now: opts.now ?? new Date(),
  });
  delete headers.host; // fetch sets it
  const res = await (opts.fetch ?? fetch)(url, { method: "PUT", headers, body: new Uint8Array(body), signal: AbortSignal.timeout(120_000) });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).replace(/\s+/g, " ");
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
    throw new Error(`Upload failed (${res.status}${code ? ` ${code}` : ""})`);
  }
}
