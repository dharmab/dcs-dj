// Tacview real-time telemetry handshake. Ported from SkyEye's pkg/telemetry/handshake.go.

export type HashAlgorithm = "CRC-64/WE" | "CRC-32/ISO-HDLC";

const CRC64WE_POLY = 0x42f0e1eba9ea3693n;
const MASK64 = 0xffffffffffffffffn;

function crc64we(bytes: Uint8Array): bigint {
  let crc = MASK64;
  for (const byte of bytes) {
    crc ^= BigInt(byte) << 56n;
    for (let i = 0; i < 8; i++) {
      const topBitSet = (crc & 0x8000000000000000n) !== 0n;
      crc = (crc << 1n) & MASK64;
      if (topBitSet) {
        crc ^= CRC64WE_POLY;
      }
    }
  }
  return crc ^ MASK64;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32IsoHdlc(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function utf16le(s: string): Uint8Array {
  const bytes = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const unit = s.charCodeAt(i);
    bytes[i * 2] = unit & 0xff;
    bytes[i * 2 + 1] = unit >> 8;
  }
  return bytes;
}

/** Hashes a Tacview password as lowercase hex without leading zeros. */
export function hashPassword(
  password: string,
  algorithm: HashAlgorithm,
): string {
  const bytes = utf16le(password);
  if (algorithm === "CRC-64/WE") {
    return crc64we(bytes).toString(16);
  }
  return crc32IsoHdlc(bytes).toString(16);
}

export function encodeClientHandshake(
  clientName: string,
  password: string,
  algorithm: HashAlgorithm,
): string {
  return [
    "XtraLib.Stream.0",
    "Tacview.RealTimeTelemetry.0",
    clientName,
    hashPassword(password, algorithm) + "\0",
  ].join("\n");
}

export interface HostHandshake {
  lowLevelProtocol: string;
  highLevelProtocol: string;
  hostname: string;
}

export function decodeHostHandshake(packet: string): HostHandshake {
  const handshake: HostHandshake = {
    lowLevelProtocol: "",
    highLevelProtocol: "",
    hostname: "",
  };
  for (const line of packet.replaceAll("\0", "").split("\n")) {
    if (line === "") {
      continue;
    }
    if (line.startsWith("XtraLib.Stream.")) {
      handshake.lowLevelProtocol = line;
    } else if (line.startsWith("Tacview.RealTimeTelemetry.")) {
      handshake.highLevelProtocol = line;
    } else {
      handshake.hostname = line;
    }
  }
  return handshake;
}
