// Replays an uncompressed .txt.acmi recording as a Tacview real-time telemetry server.
// Usage: bun scripts/fake-tacview.ts <recording.txt.acmi> [--port 42674] [--speed 1] [--password secret]
//
// Use it with `wrangler dev` by pointing a server's tacviewHost at 127.0.0.1.

import { parseArgs } from "node:util";
import { hashPassword } from "../src/tacview/handshake";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string", default: "42674" },
    speed: { type: "string", default: "1" },
    password: { type: "string", default: "" },
  },
});
const file = positionals[0];
if (!file) {
  console.error(
    "usage: bun scripts/fake-tacview.ts <recording.txt.acmi> [--port N] [--speed N] [--password S]",
  );
  process.exit(2);
}
const text = await Bun.file(file).text();
if (text.startsWith("PK")) {
  console.error("the recording is compressed; unzip it first");
  process.exit(1);
}
const lines = text.replace(/^﻿/, "").split(/\r?\n/);
const speed = Number(values.speed);
const acceptedHashes = new Set([
  hashPassword(values.password, "CRC-64/WE"),
  hashPassword(values.password, "CRC-32/ISO-HDLC"),
]);

interface Connection {
  buffer: string;
  replaying: boolean;
  closed: boolean;
}

Bun.listen<Connection>({
  hostname: "0.0.0.0",
  port: Number(values.port),
  socket: {
    open(socket) {
      socket.data = { buffer: "", replaying: false, closed: false };
      socket.write(
        "XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nfake-tacview\n\0",
      );
    },
    data(socket, chunk) {
      if (socket.data.replaying) {
        return;
      }
      socket.data.buffer += chunk.toString();
      const nul = socket.data.buffer.indexOf("\0");
      if (nul < 0) {
        return;
      }
      const hash = socket.data.buffer.slice(0, nul).split("\n")[3] ?? "";
      if (!acceptedHashes.has(hash)) {
        console.log(`rejected client with password hash ${hash}`);
        socket.end();
        return;
      }
      console.log("client connected, replaying");
      socket.data.replaying = true;
      void replay(socket);
    },
    close(socket) {
      socket.data.closed = true;
      console.log("client disconnected");
    },
  },
});
console.log(`listening on port ${values.port}`);

async function replay(socket: {
  write(s: string): number;
  data: Connection;
}): Promise<void> {
  const started = performance.now();
  for (const line of lines) {
    if (line.startsWith("#")) {
      const frame = Number.parseFloat(line.slice(1));
      const wait = (frame * 1000) / speed - (performance.now() - started);
      if (wait > 0) {
        await Bun.sleep(wait);
      }
    }
    if (socket.data.closed) {
      return;
    }
    socket.write(line + "\n");
  }
  console.log("recording finished");
}
