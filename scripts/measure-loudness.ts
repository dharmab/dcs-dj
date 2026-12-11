// Measures the loudness of each track in the R2 bucket's playlists and writes
// it to the playlists as #EXT-DCSDJ-LOUDNESS tags. Requires ffmpeg and a
// Cloudflare CLI (`cf`) login.
// Usage: bun scripts/measure-loudness.ts <bucket> [--out <dir>] [--jobs <n>]
//          [--remeasure] [--upload]
//
// The script downloads playlists/<category>.m3u8 and each track that has no
// measurement, and writes the updated playlists to <dir> (default
// "playlists"). Measurements are also saved to <dir>/loudness.json, so an
// interrupted run resumes where it stopped. --remeasure measures all tracks
// again. --jobs sets the number of parallel downloads (default 8). With
// --upload, the script uploads the updated playlists to the bucket.

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { parseArgs } from "node:util";
import { CATEGORIES, type Category } from "../src/dj/category";
import {
  LOUDNESS_TAG,
  type Loudness,
  parsePlaylist,
  toObjectPath,
} from "../src/dj/playlist";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    out: { type: "string", default: "playlists" },
    jobs: { type: "string", default: "8" },
    remeasure: { type: "boolean", default: false },
    upload: { type: "boolean", default: false },
  },
  allowPositionals: true,
});
const bucket = positionals[0];
const jobs = Number.parseInt(values.jobs, 10);
const hasValidArgs = bucket !== undefined && positionals.length === 1;
const hasValidJobs = Number.isInteger(jobs) && jobs > 0;
if (!hasValidArgs || !hasValidJobs) {
  console.error(
    "usage: bun scripts/measure-loudness.ts <bucket> [--out <dir>] [--jobs <n>] [--remeasure] [--upload]",
  );
  process.exit(2);
}
const outDir = values.out;
const cacheFile = join(outDir, "loudness.json");

await mkdir(outDir, { recursive: true });
const workDir = await mkdtemp(join(tmpdir(), "dcs-dj-loudness-"));
let failures = 0;

try {
  const playlists = new Map<Category, string>();
  for (const category of CATEGORIES) {
    const file = join(workDir, `${category}.m3u8`);
    const downloaded = await r2Object("get", playlistKey(category), file);
    if (!downloaded) {
      console.error(`cannot download ${playlistKey(category)}`);
      failures++;
      continue;
    }
    playlists.set(category, await Bun.file(file).text());
  }

  const measurements = new Map<string, Loudness>();
  if (!values.remeasure) {
    for (const text of playlists.values()) {
      for (const track of parsePlaylist(text)) {
        if (track.loudness) {
          measurements.set(track.file, track.loudness);
        }
      }
    }
    const cache = Bun.file(cacheFile);
    if (await cache.exists()) {
      const cached = (await cache.json()) as Record<string, Loudness>;
      for (const [key, loudness] of Object.entries(cached)) {
        measurements.set(key, loudness);
      }
    }
  }

  const allKeys = new Set<string>();
  for (const text of playlists.values()) {
    for (const track of parsePlaylist(text)) {
      allKeys.add(track.file);
    }
  }
  const pending = [...allKeys].filter((key) => !measurements.has(key));
  console.log(
    `${allKeys.size} tracks, ${pending.length} to measure with ${jobs} parallel jobs`,
  );

  let done = 0;
  let cacheWrite: Promise<unknown> = Promise.resolve();
  const measureNext = async (worker: number): Promise<void> => {
    for (let key = pending.shift(); key; key = pending.shift()) {
      const loudness = await measureObject(key, worker);
      done++;
      if (!loudness) {
        continue;
      }
      measurements.set(key, loudness);
      // Chain the writes so that two workers do not write the file at once.
      const snapshot = JSON.stringify(
        Object.fromEntries(measurements),
        null,
        2,
      );
      cacheWrite = cacheWrite.then(() => Bun.write(cacheFile, snapshot));
      await cacheWrite;
      const integrated = loudness.integrated.toFixed(1);
      const truePeak = loudness.truePeak.toFixed(1);
      console.log(
        `[${done}/${allKeys.size}] ${integrated} LUFS ${truePeak} dBTP  ${key}`,
      );
    }
  };
  const workers = Array.from({ length: jobs }, (_, i) => measureNext(i));
  await Promise.all(workers);

  for (const [category, text] of playlists) {
    const file = join(outDir, `${category}.m3u8`);
    await Bun.write(file, addLoudnessTags(text, measurements));
    console.log(`wrote ${file}`);
    if (values.upload) {
      const uploaded = await r2Object("put", playlistKey(category), file);
      if (!uploaded) {
        console.error(`cannot upload ${playlistKey(category)}`);
        failures++;
      }
    }
  }
} finally {
  await rm(workDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.error(`${failures} errors. Unmeasured tracks use the default gain.`);
  process.exit(1);
}

function playlistKey(category: Category): string {
  return `playlists/${category}.m3u8`;
}

function addLoudnessTags(
  text: string,
  measurements: Map<string, Loudness>,
): string {
  const output: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith(LOUDNESS_TAG)) {
      continue;
    }
    const isTrack = line !== "" && !line.startsWith("#");
    const loudness = isTrack ? measurements.get(toObjectPath(line)) : undefined;
    if (loudness) {
      const integrated = loudness.integrated.toFixed(1);
      const truePeak = loudness.truePeak.toFixed(1);
      output.push(`${LOUDNESS_TAG}${integrated},${truePeak}`);
    }
    output.push(raw);
  }
  return output.join("\n");
}

async function measureObject(
  key: string,
  worker: number,
): Promise<Loudness | undefined> {
  const file = join(workDir, `track-${worker}${extname(key)}`);
  try {
    const downloaded = await r2Object("get", key, file);
    if (!downloaded) {
      throw new Error("download failed");
    }
    return await measure(file);
  } catch (err) {
    failures++;
    console.error(`cannot measure ${key}: ${(err as Error).message}`);
    return undefined;
  } finally {
    await rm(file, { force: true });
  }
}

// `cf r2 objects get` writes the object body to stdout, so the download is
// written to the file through stdout.
async function r2Object(
  action: "get" | "put",
  key: string,
  file: string,
): Promise<boolean> {
  const command = [
    "bunx",
    "cf",
    "r2",
    "objects",
    action,
    key,
    "--bucket-name",
    bucket!,
  ];
  const isUpload = action === "put";
  if (isUpload) {
    command.push("--file", file);
  }
  const stdout = isUpload ? "ignore" : Bun.file(file);
  const proc = Bun.spawn(command, { stdout, stderr: "pipe" });
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    console.error(stderr.trim());
  }
  return exitCode === 0;
}

async function measure(file: string): Promise<Loudness> {
  const proc = Bun.spawn(
    [
      "ffmpeg",
      "-hide_banner",
      "-nostats",
      "-i",
      file,
      "-af",
      "loudnorm=print_format=json",
      "-f",
      "null",
      "-",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  const stderr = await new Response(proc.stderr).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`ffmpeg exited with code ${exitCode}`);
  }
  const jsonStart = stderr.lastIndexOf("{");
  const json = stderr.slice(jsonStart, stderr.indexOf("}", jsonStart) + 1);
  const result = JSON.parse(json) as { input_i: string; input_tp: string };
  const integrated = Number.parseFloat(result.input_i);
  const truePeak = Number.parseFloat(result.input_tp);
  const isValid = Number.isFinite(integrated) && Number.isFinite(truePeak);
  if (!isValid) {
    throw new Error(`invalid measurement ${json}`);
  }
  return { integrated, truePeak };
}
