// Serves audio files from the R2 bucket with range request support.

/** The subset of an R2 object that serveAudio reads. */
export interface AudioObject {
  size: number;
  httpEtag: string;
  range?:
    | {
        offset?: number | undefined;
        length?: number | undefined;
        suffix?: number | undefined;
      }
    | undefined;
  body?: ReadableStream | undefined;
  writeHttpMetadata(headers: Headers): void;
}

/** The subset of an R2 bucket that serveAudio reads. */
export interface AudioBucket {
  head(key: string): Promise<AudioObject | null>;
  get(
    key: string,
    options: { range: Headers; onlyIf: Headers },
  ): Promise<AudioObject | null>;
}

function contentType(key: string): string | undefined {
  const lower = key.toLowerCase();
  if (lower.endsWith(".opus") || lower.endsWith(".ogg")) {
    return "audio/ogg";
  }
  if (lower.endsWith(".webm")) {
    return "audio/webm";
  }
  return undefined;
}

/**
 * Converts a URL path below /audio/ to an object key, relative to the bucket root.
 * Returns undefined if the path is invalid or is not an audio file.
 */
export function audioKey(path: string): string | undefined {
  let decoded: string;
  try {
    decoded = path.split("/").map(decodeURIComponent).join("/");
  } catch {
    return undefined;
  }
  const segments = decoded.split("/");
  const hasTraversal = segments.some(
    (s) => s === ".." || s === "." || s === "",
  );
  const isAudio = contentType(decoded) !== undefined;
  return hasTraversal || !isAudio ? undefined : decoded;
}

export async function serveAudio(
  request: Request,
  bucket: AudioBucket,
  path: string,
): Promise<Response> {
  const key = audioKey(path);
  if (!key) {
    return new Response("bad path", { status: 400 });
  }
  const isHead = request.method === "HEAD";
  const object = isHead
    ? await bucket.head(key)
    : await bucket.get(key, {
        range: request.headers,
        onlyIf: request.headers,
      });
  if (!object) {
    return new Response("not found", { status: 404 });
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.has("Content-Type")) {
    const type = contentType(key);
    if (type) {
      headers.set("Content-Type", type);
    }
  }
  headers.set("ETag", object.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "private, max-age=86400");

  if (isHead || object.body === undefined) {
    // A GET without a body means an If-None-Match or similar precondition matched.
    headers.set("Content-Length", String(object.size));
    return new Response(null, { status: isHead ? 200 : 304, headers });
  }

  const range = object.range;
  const isPartial = request.headers.has("Range") && range !== undefined;
  if (!isPartial) {
    headers.set("Content-Length", String(object.size));
    return new Response(object.body, { status: 200, headers });
  }
  let start: number;
  let length: number;
  if (range.suffix !== undefined) {
    length = Math.min(range.suffix, object.size);
    start = object.size - length;
  } else {
    start = range.offset ?? 0;
    length = range.length ?? object.size - start;
  }
  headers.set(
    "Content-Range",
    `bytes ${start}-${start + length - 1}/${object.size}`,
  );
  headers.set("Content-Length", String(length));
  return new Response(object.body, { status: 206, headers });
}
