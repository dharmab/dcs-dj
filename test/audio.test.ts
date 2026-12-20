import { describe, expect, test } from "bun:test";
import {
  type AudioBucket,
  type AudioObject,
  audioKey,
  serveAudio,
} from "../src/audio";

const SIZE = 1000;
const BYTES = new Uint8Array(SIZE).map((_, i) => i % 256);

/** A bucket with one object, "track.opus", that parses Range and If-None-Match like R2. */
function fakeBucket(): AudioBucket & { keys: string[] } {
  const keys: string[] = [];
  const object = (
    range?: AudioObject["range"],
    withBody = true,
  ): AudioObject => {
    let body: ReadableStream | undefined;
    if (withBody) {
      let start = 0;
      let end = SIZE;
      if (range?.suffix !== undefined) {
        start = SIZE - range.suffix;
      } else if (range) {
        start = range.offset ?? 0;
        end = range.length === undefined ? SIZE : start + range.length;
      }
      body = new Response(BYTES.slice(start, end)).body!;
    }
    return {
      size: SIZE,
      httpEtag: '"etag"',
      range,
      body,
      writeHttpMetadata: () => {},
    };
  };

  function lookup(
    key: string,
    range: Headers,
    onlyIf: Headers,
  ): AudioObject | null {
    if (key !== "track.opus") {
      return null;
    }
    if (onlyIf.get("If-None-Match") === '"etag"') {
      return object(undefined, false);
    }
    const header = range.get("Range");
    const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header) : null;
    if (!match) {
      return object();
    }
    const [, from, to] = match;
    if (from === "") {
      return object({ suffix: Number(to) });
    }
    const offset = Number(from);
    const length = to === "" ? undefined : Number(to) - offset + 1;
    return object({ offset, length });
  }

  return {
    keys,
    head(key) {
      keys.push(key);
      return Promise.resolve(
        key === "track.opus" ? object(undefined, false) : null,
      );
    },
    get(key, { range, onlyIf }) {
      keys.push(key);
      return Promise.resolve(lookup(key, range, onlyIf));
    },
  };
}

function request(method: string, headers: Record<string, string> = {}) {
  return new Request("https://example.com/s/x/audio/track.opus", {
    method,
    headers,
  });
}

describe("serveAudio", () => {
  test("full file", async () => {
    const response = await serveAudio(
      request("GET"),
      fakeBucket(),
      "track.opus",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("1000");
    expect(response.headers.get("Content-Type")).toBe("audio/ogg");
    expect(response.headers.get("Accept-Ranges")).toBe("bytes");
    expect((await response.arrayBuffer()).byteLength).toBe(SIZE);
  });

  test("range", async () => {
    const response = await serveAudio(
      request("GET", { Range: "bytes=100-199" }),
      fakeBucket(),
      "track.opus",
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 100-199/1000");
    expect(response.headers.get("Content-Length")).toBe("100");
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body[0]).toBe(100);
  });

  test("open-ended range", async () => {
    const response = await serveAudio(
      request("GET", { Range: "bytes=900-" }),
      fakeBucket(),
      "track.opus",
    );
    expect(response.headers.get("Content-Range")).toBe("bytes 900-999/1000");
    expect(response.headers.get("Content-Length")).toBe("100");
  });

  test("suffix range", async () => {
    const response = await serveAudio(
      request("GET", { Range: "bytes=-500" }),
      fakeBucket(),
      "track.opus",
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("Content-Range")).toBe("bytes 500-999/1000");
    expect(response.headers.get("Content-Length")).toBe("500");
  });

  test("matching ETag returns 304", async () => {
    const response = await serveAudio(
      request("GET", { "If-None-Match": '"etag"' }),
      fakeBucket(),
      "track.opus",
    );
    expect(response.status).toBe(304);
  });

  test("HEAD", async () => {
    const response = await serveAudio(
      request("HEAD"),
      fakeBucket(),
      "track.opus",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Length")).toBe("1000");
    expect(response.body).toBeNull();
  });

  test("missing file", async () => {
    const response = await serveAudio(
      request("GET"),
      fakeBucket(),
      "nope.opus",
    );
    expect(response.status).toBe(404);
  });

  test("path traversal is rejected without reading the bucket", async () => {
    const bucket = fakeBucket();
    for (const path of [
      "../track.opus",
      "a/%2E%2E/track.opus",
      "a//track.opus",
      "%E0%A4%A.opus",
    ]) {
      const response = await serveAudio(request("GET"), bucket, path);
      expect(response.status).toBe(400);
    }
    expect(bucket.keys).toEqual([]);
  });
});

describe("audioKey", () => {
  test("decodes each path segment", () => {
    expect(audioKey("combat/two%20words.opus")).toBe("combat/two words.opus");
  });

  test("rejects files that are not audio, such as playlists", () => {
    expect(audioKey("playlists/briefing.m3u8")).toBeUndefined();
    expect(audioKey("Briefings.fpl")).toBeUndefined();
  });
});
