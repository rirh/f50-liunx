import type { CaptureFlowDetail, CaptureFlowSummary } from "./api";

export interface DecodedBody {
  bytes: Uint8Array;
  text: string | null;
  json: string | null;
  imageDataUrl: string | null;
  isBinary: boolean;
  hex: string;
}

const textDecoder = new TextDecoder("utf-8", { fatal: false });

export function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  try {
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

export function formatHexDump(bytes: Uint8Array, maxBytes = 4096): string {
  if (bytes.length === 0) return "";
  const len = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let offset = 0; offset < len; offset += 16) {
    const addr = offset.toString(16).padStart(8, "0");
    const hexParts: string[] = [];
    let ascii = "";
    for (let i = 0; i < 16; i++) {
      if (offset + i < len) {
        const b = bytes[offset + i];
        hexParts.push(b.toString(16).padStart(2, "0"));
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
      } else {
        hexParts.push("  ");
        ascii += " ";
      }
      if (i === 7) hexParts.push("");
    }
    lines.push(`${addr}  ${hexParts.join(" ")}  |${ascii}|`);
  }
  if (bytes.length > maxBytes) {
    lines.push(`... (${bytes.length - maxBytes} more bytes omitted)`);
  }
  return lines.join("\n");
}

function isLikelyTextMime(mime: string): boolean {
  const m = mime.toLowerCase().split(";")[0].trim();
  if (!m) return false;
  return (
    m.startsWith("text/") ||
    m.includes("json") ||
    m.includes("xml") ||
    m.includes("javascript") ||
    m.includes("ecmascript") ||
    m.includes("x-www-form-urlencoded") ||
    m.includes("graphql") ||
    m.includes("yaml") ||
    m.includes("csv")
  );
}

function isImageMime(mime: string): boolean {
  const m = mime.toLowerCase().split(";")[0].trim();
  return (
    m === "image/png" ||
    m === "image/jpeg" ||
    m === "image/gif" ||
    m === "image/webp" ||
    m === "image/svg+xml" ||
    m === "image/x-icon" ||
    m === "image/bmp" ||
    m === "image/avif"
  );
}

function looksBinary(bytes: Uint8Array): boolean {
  const sample = Math.min(bytes.length, 1024);
  if (sample === 0) return false;
  let nonPrintable = 0;
  for (let i = 0; i < sample; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) nonPrintable++;
  }
  return nonPrintable / sample > 0.15;
}

export function decodeBody(b64: string, contentType: string): DecodedBody {
  const bytes = base64ToBytes(b64);
  if (bytes.length === 0) {
    return {
      bytes,
      text: null,
      json: null,
      imageDataUrl: null,
      isBinary: false,
      hex: "",
    };
  }

  const mime = contentType.toLowerCase().split(";")[0].trim();
  const hex = formatHexDump(bytes);

  if (isImageMime(mime)) {
    return {
      bytes,
      text: mime === "image/svg+xml" ? textDecoder.decode(bytes) : null,
      json: null,
      imageDataUrl: `data:${mime};base64,${b64}`,
      isBinary: mime !== "image/svg+xml",
      hex,
    };
  }

  const binary = !isLikelyTextMime(mime) && looksBinary(bytes);
  if (binary) {
    return {
      bytes,
      text: null,
      json: null,
      imageDataUrl: null,
      isBinary: true,
      hex,
    };
  }

  const text = textDecoder.decode(bytes);
  let json: string | null = null;
  const trimmed = text.trim();
  if (
    mime.includes("json") ||
    trimmed.startsWith("{") ||
    trimmed.startsWith("[")
  ) {
    try {
      json = JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      json = null;
    }
  }

  return {
    bytes,
    text,
    json,
    imageDataUrl: null,
    isBinary: false,
    hex,
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const SKIP_CURL_HEADERS = new Set([
  "host",
  "content-length",
  "connection",
  "proxy-connection",
  "keep-alive",
  "transfer-encoding",
]);

export function buildCurl(flow: CaptureFlowDetail): string {
  const parts: string[] = ["curl"];
  const method = (flow.method || "GET").toUpperCase();
  if (method !== "GET") {
    parts.push(`-X ${shellQuote(method)}`);
  }
  parts.push(shellQuote(flow.url));

  let compressed = false;
  for (const [k, v] of flow.req_headers) {
    const lower = k.toLowerCase();
    if (lower === "accept-encoding" && /gzip|deflate|br/i.test(v)) {
      compressed = true;
    }
    if (SKIP_CURL_HEADERS.has(lower)) continue;
    parts.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  }

  if (flow.req_body_b64) {
    const bytes = base64ToBytes(flow.req_body_b64);
    if (bytes.length > 0) {
      if (looksBinary(bytes)) {
        parts.push(`--data-binary ${shellQuote(`<${bytes.length} bytes>`)}`);
      } else {
        parts.push(`--data-raw ${shellQuote(textDecoder.decode(bytes))}`);
      }
    }
  }

  if (compressed) {
    parts.push("--compressed");
  }

  return parts.join(" \\\n  ");
}

function parseQueryString(url: string): { name: string; value: string }[] {
  try {
    const u = new URL(url);
    const out: { name: string; value: string }[] = [];
    u.searchParams.forEach((value, name) => out.push({ name, value }));
    return out;
  } catch {
    return [];
  }
}

function statusTextOf(status: number): string {
  const map: Record<number, string> = {
    200: "OK",
    201: "Created",
    204: "No Content",
    206: "Partial Content",
    301: "Moved Permanently",
    302: "Found",
    304: "Not Modified",
    307: "Temporary Redirect",
    308: "Permanent Redirect",
    400: "Bad Request",
    401: "Unauthorized",
    403: "Forbidden",
    404: "Not Found",
    405: "Method Not Allowed",
    408: "Request Timeout",
    409: "Conflict",
    429: "Too Many Requests",
    500: "Internal Server Error",
    502: "Bad Gateway",
    503: "Service Unavailable",
    504: "Gateway Timeout",
  };
  return map[status] ?? "";
}

function findHeader(headers: [string, string][], name: string): string {
  const target = name.toLowerCase();
  for (const [k, v] of headers) {
    if (k.toLowerCase() === target) return v;
  }
  return "";
}

export function exportHar(
  flows: CaptureFlowSummary[],
  details: Map<number, CaptureFlowDetail>,
): string {
  const entries = flows.map((summary) => {
    const detail = details.get(summary.id);
    const reqHeaders = detail?.req_headers ?? [];
    const resHeaders = detail?.res_headers ?? [];
    const reqMime = findHeader(reqHeaders, "content-type");
    const resMime = summary.content_type || findHeader(resHeaders, "content-type");

    let postData:
      | { mimeType: string; text: string }
      | undefined;
    if (detail?.req_body_b64) {
      const decoded = decodeBody(detail.req_body_b64, reqMime);
      postData = {
        mimeType: reqMime || "application/octet-stream",
        text: decoded.text ?? detail.req_body_b64,
      };
    }

    const resContent: {
      size: number;
      mimeType: string;
      text?: string;
      encoding?: string;
    } = {
      size: summary.res_size,
      mimeType: resMime || "application/octet-stream",
    };

    if (detail?.res_body_b64) {
      const decoded = decodeBody(detail.res_body_b64, resMime);
      if (decoded.text !== null && !decoded.isBinary) {
        resContent.text = decoded.text;
      } else {
        resContent.text = detail.res_body_b64;
        resContent.encoding = "base64";
      }
    }

    const startedMs =
      summary.started_at > 1e12 ? summary.started_at : summary.started_at * 1000;

    return {
      startedDateTime: new Date(startedMs || Date.now()).toISOString(),
      time: summary.duration_ms || 0,
      request: {
        method: summary.method,
        url: summary.url,
        httpVersion: summary.protocol || "HTTP/1.1",
        cookies: [],
        headers: reqHeaders.map(([name, value]) => ({ name, value })),
        queryString: parseQueryString(summary.url),
        headersSize: -1,
        bodySize: summary.req_size,
        ...(postData ? { postData } : {}),
      },
      response: {
        status: summary.status,
        statusText: statusTextOf(summary.status),
        httpVersion: summary.protocol || "HTTP/1.1",
        cookies: [],
        headers: resHeaders.map(([name, value]) => ({ name, value })),
        content: resContent,
        redirectURL: findHeader(resHeaders, "location"),
        headersSize: -1,
        bodySize: summary.res_size,
      },
      cache: {},
      timings: {
        send: 0,
        wait: summary.duration_ms || 0,
        receive: 0,
      },
      serverIPAddress: "",
      comment: summary.client_ip ? `client=${summary.client_ip}` : undefined,
    };
  });

  return JSON.stringify(
    {
      log: {
        version: "1.2",
        creator: {
          name: "F50 Capture",
          version: "1.0",
        },
        entries,
      },
    },
    null,
    2,
  );
}

export function downloadBlob(
  content: string | Blob,
  filename: string,
  mimeType = "application/octet-stream",
) {
  const blob =
    content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
