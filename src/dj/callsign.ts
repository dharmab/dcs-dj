// Callsign normalization follows SkyEye's internal/normalize. Callsign validation
// follows the format in SkyEye's docs/PLAYER.md, which is stricter than SkyEye's parser.

const isLetter = (c: string) => /\p{L}/u.test(c);
const isDigit = (c: string) => /\p{Nd}/u.test(c);
const isSpace = (c: string) => /\s/u.test(c);

function collapseSpaces(s: string): string {
  return s
    .split(/\s+/)
    .filter((f) => f !== "")
    .join(" ");
}

export function normalize(s: string): string {
  if (s === "") {
    return "";
  }
  const chars = Array.from(s);
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const next = chars[i + 1];
    const isSeparator = c === "-" || c === "_";
    const isPeriodBeforeNonSpace =
      c === "." && next !== undefined && !isSpace(next);
    if (isSeparator || isPeriodBeforeNonSpace) {
      out += " ";
      continue;
    }
    if (isLetter(c) || isDigit(c) || isSpace(c)) {
      out += c.toLowerCase();
      const isLetterBeforeDigit =
        isLetter(c) && next !== undefined && isDigit(next);
      if (isLetterBeforeDigit) {
        out += " ";
      }
    }
  }
  return collapseSpaces(out);
}

export function spaceDigits(s: string): string {
  let out = "";
  for (const c of s) {
    if (isDigit(c)) {
      out += " ";
    }
    out += c;
  }
  return normalize(out);
}

/** A single word followed by one to three space-delimited digits, e.g. "wardog 1 4". */
const CALLSIGN_PATTERN = /^\p{L}+( \p{Nd}){1,3}$/u;

/**
 * Parses a pilot name in the format SkyEye's player documentation recommends:
 * a word, one to three digits, a pipe, and a username, e.g. "Mobius 1 | Reaper".
 * Content in brackets, such as a clan tag, is ignored.
 *
 * Returns the normalized callsign (lowercase, digits space-delimited), such as
 * "mobius 1", or undefined if the name does not match the format. Names without
 * the pipe and username are rejected so that AI unit names are not treated as players.
 */
export function parsePilotCallsign(pilot: string): string | undefined {
  const withoutTags = pilot.replace(/\[.*?\]/g, "");
  const pipe = withoutTags.indexOf("|");
  if (pipe < 0) {
    return undefined;
  }
  const username = withoutTags.slice(pipe + 1).trim();
  if (username === "") {
    return undefined;
  }
  const callsign = spaceDigits(withoutTags.slice(0, pipe));
  return CALLSIGN_PATTERN.test(callsign) ? callsign : undefined;
}
