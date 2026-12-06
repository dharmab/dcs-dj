// Converts a foobar2000 .fpl playlist to .m3u8.
// Usage: bun scripts/fpl2m3u8.ts <input.fpl> <output.m3u8>
//
// The .fpl format is undocumented. Track locations are stored as NUL-terminated
// UTF-8 "file://" strings, which this script extracts in order.

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: bun scripts/fpl2m3u8.ts <input.fpl> <output.m3u8>");
  process.exit(2);
}

const bytes = new Uint8Array(await Bun.file(input).arrayBuffer());
const marker = new TextEncoder().encode("file://");
const decoder = new TextDecoder();
const paths: string[] = [];
for (let i = 0; i + marker.length <= bytes.length; i++) {
  const isMarker = marker.every((b, j) => bytes[i + j] === b);
  if (!isMarker) {
    continue;
  }
  let end = bytes.indexOf(0, i);
  if (end < 0) {
    end = bytes.length;
  }
  paths.push(decoder.decode(bytes.subarray(i + marker.length, end)));
  i = end;
}

if (paths.length === 0) {
  console.error(`no tracks found in ${input}`);
  process.exit(1);
}
await Bun.write(output, ["#EXTM3U", ...paths, ""].join("\n"));
console.log(`wrote ${paths.length} tracks to ${output}`);
