import { describe, expect, test } from "bun:test";
import {
  createToken,
  passwordMatches,
  readCookie,
  sessionCookie,
  verifyToken,
} from "../src/auth";
import { DEFAULT_SETTINGS } from "../src/config";
import { parsePilotCallsign } from "../src/dj/callsign";
import { parsePlaylist, trackGainDb, trackInfo } from "../src/dj/playlist";
import {
  AcmiLineReader,
  AcmiState,
  parseObjectUpdate,
} from "../src/tacview/acmi";
import { encodeClientHandshake, hashPassword } from "../src/tacview/handshake";

describe("hashPassword", () => {
  // Expected values from SkyEye's handshake_test.go.
  test.each([
    ["", "CRC-64/WE", "0"],
    ["", "CRC-32/ISO-HDLC", "0"],
    ["local", "CRC-32/ISO-HDLC", "e528f7a6"],
    ["local", "CRC-64/WE", "16d6497244e5930b"],
  ] as const)("%p %s", (password, algorithm, expected) => {
    expect(hashPassword(password, algorithm)).toBe(expected);
  });

  test("client handshake", () => {
    expect(encodeClientHandshake("DCS DJ", "local", "CRC-64/WE")).toBe(
      "XtraLib.Stream.0\nTacview.RealTimeTelemetry.0\nDCS DJ\n16d6497244e5930b\0",
    );
  });
});

describe("parsePilotCallsign", () => {
  test.each([
    ["Mobius 1 | Reaper", "mobius 1"],
    ["Wardog 14 | Jeff", "wardog 1 4"],
    ["Wardog 1-4 | Jeff", "wardog 1 4"],
    ["WARDOG14|Jeff", "wardog 1 4"],
    ["Red 243 | Jeff", "red 2 4 3"],
    ["[CLAN] Wolf 1 [1SG] | Jeff", "wolf 1"],
    ["[Wolf 1 | Jeff", "wolf 1"],
    ["Wolf 1 | [CLAN] Jeff", "wolf 1"],
  ])("%p", (input, expected) => {
    expect(parsePilotCallsign(input)).toBe(expected);
  });

  test.each([
    "",
    "jeff",
    "Wardog 14",
    "Aerial-1-1",
    "Su-27 #001",
    "Eagle One | Jeff",
    "Dark Star 1 | Jeff",
    "Wardog 1234 | Jeff",
    "Wardog 14 |",
    "Wardog 14 | [CLAN]",
    "| Jeff",
  ])("invalid %p", (input) => {
    expect(parsePilotCallsign(input)).toBeUndefined();
  });
});

describe("ACMI", () => {
  test("line reader joins continuation lines and splits chunks", () => {
    const reader = new AcmiLineReader();
    expect(reader.push("a,Name=x\\\ny\nb,")).toEqual(["a,Name=x\ny"]);
    expect(reader.push("Pilot=z\n")).toEqual(["b,Pilot=z"]);
  });

  test("parses escaped commas", () => {
    const update = parseObjectUpdate("1a,Pilot=Foo\\, Bar,Name=F-16C_50");
    expect(update.id).toBe("1a");
    expect(update.properties.get("Pilot")).toBe("Foo, Bar");
    expect(update.properties.get("Name")).toBe("F-16C_50");
  });

  test("tracks objects and ground speed", () => {
    const state = new AcmiState();
    for (const line of [
      "FileType=text/acmi/tacview",
      "0,ReferenceLongitude=40,ReferenceLatitude=40",
      "#0",
      "101,T=0|0|1000,Type=Air+FixedWing,Name=F-16C_50,Pilot=Wardog 14,Coalition=Enemies,AGL=900",
      "#10",
      // 1 minute of latitude is 1 nmi. 1 nmi in 10 seconds is 360 knots.
      `101,T=|${1 / 60}|`,
    ]) {
      state.feedLine(line);
    }
    const o = state.objects.get("101")!;
    expect(o.coalition).toBe("blue");
    expect(o.types.has("FixedWing")).toBe(true);
    expect(o.lat).toBeCloseTo(40 + 1 / 60);
    expect(o.alt).toBe(1000);
    expect(o.speedKt).toBeCloseTo(360, -1);

    state.feedLine("#20");
    state.settleStationaryObjects();
    expect(o.speedKt).toBe(0);

    state.feedLine("-101");
    expect(state.objects.has("101")).toBe(false);
  });
});

describe("trackInfo", () => {
  test.each([
    [
      "Ace Combat 4 - Aquila.opus",
      { title: "Aquila", soundtrack: "Ace Combat 4" },
    ],
    [
      "Project Wingman - King's Court.opus",
      { title: "King's Court", soundtrack: "Project Wingman" },
    ],
    [
      "Ace Combat 4 - Enemy Attack .opus",
      { title: "Enemy Attack", soundtrack: "Ace Combat 4" },
    ],
    [
      "combat/Ace Combat 7 - Daredevil.opus",
      { title: "Daredevil", soundtrack: "Ace Combat 7" },
    ],
    ["Untitled.opus", { title: "Untitled" }],
  ])("%p", (file, expected) => {
    expect(trackInfo(file)).toEqual(expected);
  });

  test.each([
    ["Ace Combat 0 - Zero.opus", "Ace Combat Zero: The Belkan War"],
    ["Ace Combat 4 - Aquila.opus", "Ace Combat 04: Shattered Skies"],
    ["Ace Combat 5 - Hangar I.opus", "Ace Combat 5: The Unsung War"],
    ["Ace Combat 6 - Sortie 1.opus", "Ace Combat 6: Fires of Liberation"],
    ["Ace Combat 7 - Daredevil.opus", "Ace Combat 7: Skies Unknown"],
    ["Ace Combat 8 - Sortie.opus", "Ace Combat 8: Wings of Theve"],
    ["Project Wingman - Kings.opus", "Project Wingman"],
    [
      "Project Wingman Frontline 59 - Frontline.opus",
      "Project Wingman: Frontline 59",
    ],
  ])("default soundtrack name for %p", (file, soundtrack) => {
    expect(trackInfo(file, DEFAULT_SETTINGS.soundtrackNames).soundtrack).toBe(
      soundtrack,
    );
  });
});

describe("parsePlaylist", () => {
  test("reduces absolute paths to file names and keeps relative paths", () => {
    const tracks = parsePlaylist(
      [
        "\uFEFF#EXTM3U",
        "#EXTINF:1800,Artist - Title",
        "D:\\Music\\DCS\\Briefing One.opus",
        "file:///home/me/Music/two%20words.opus",
        "/srv/music/three.opus",
        "./briefing/four.opus",
      ].join("\r\n"),
    );
    expect(tracks).toEqual([
      { file: "Briefing One.opus", duration: 1800 },
      { file: "two words.opus", duration: null },
      { file: "three.opus", duration: null },
      { file: "briefing/four.opus", duration: null },
    ]);
  });

  test("reads loudness tags for the next track only", () => {
    const tracks = parsePlaylist(
      [
        "#EXTM3U",
        "#EXT-DCSDJ-LOUDNESS:-11.5,-0.2",
        "#EXTINF:180,Title",
        "one.opus",
        "two.opus",
        "#EXT-DCSDJ-LOUDNESS:garbage",
        "three.opus",
      ].join("\n"),
    );
    expect(tracks).toEqual([
      {
        file: "one.opus",
        duration: 180,
        loudness: { integrated: -11.5, truePeak: -0.2 },
      },
      { file: "two.opus", duration: null },
      { file: "three.opus", duration: null },
    ]);
  });
});

describe("trackGainDb", () => {
  const settings = {
    targetLoudnessLufs: -16,
    maxTruePeakDbtp: -1,
    defaultGainDb: -4,
  };

  test("lowers a loud track to the target", () => {
    expect(trackGainDb({ integrated: -10, truePeak: 0 }, settings)).toBe(-6);
  });

  test("limits gain on a quiet track by its true peak", () => {
    expect(trackGainDb({ integrated: -22, truePeak: -3 }, settings)).toBe(2);
  });

  test("uses the default gain for an unmeasured track", () => {
    expect(trackGainDb(undefined, settings)).toBe(-4);
  });
});

describe("session tokens", () => {
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  test("verify", async () => {
    const token = await createToken("pw", "srv", nowSeconds() + 60);
    expect(await verifyToken(token, "pw", "srv")).toBe(true);
    expect(await verifyToken(token, "changed", "srv")).toBe(false);
    expect(await verifyToken(token, "pw", "other")).toBe(false);
    expect(await verifyToken("garbage", "pw", "srv")).toBe(false);
  });

  test("expired", async () => {
    const token = await createToken("pw", "srv", nowSeconds() - 60);
    expect(await verifyToken(token, "pw", "srv")).toBe(false);
  });

  test("passwordMatches", async () => {
    expect(await passwordMatches("pw", "pw")).toBe(true);
    expect(await passwordMatches("pw2", "pw")).toBe(false);
    expect(await passwordMatches("", "pw")).toBe(false);
  });

  test("session cookie", () => {
    const cookie = sessionCookie("op-infinity", "token", 60);
    expect(cookie).toBe(
      "dj_op_infinity=token; Max-Age=60; Path=/s/op-infinity; HttpOnly; Secure; SameSite=Strict",
    );
    const request = new Request("https://example.com", {
      headers: { Cookie: "other=1; dj_op_infinity=token" },
    });
    expect(readCookie(request, "dj_op_infinity")).toBe("token");
  });
});
