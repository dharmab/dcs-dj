import { describe, expect, test } from "bun:test";
import { listServers } from "../src/config";
import { renderServerList } from "../src/home";

describe("listServers", () => {
  test("sorts by name, defaults the name to the ID, and skips invalid IDs", () => {
    const env = {
      SERVERS: {
        zulu: { name: "Alpha", tacviewHost: "a", tacviewPort: 1 },
        bravo: { tacviewHost: "b", tacviewPort: 1 },
        "Bad ID": { tacviewHost: "c", tacviewPort: 1 },
      },
    };
    expect(listServers(env)).toEqual([
      { id: "zulu", name: "Alpha" },
      { id: "bravo", name: "bravo" },
    ]);
  });

  test("reads SERVERS set as a JSON string", () => {
    const env = {
      SERVERS: JSON.stringify({ x: { tacviewHost: "h", tacviewPort: 1 } }),
    };
    expect(listServers(env as never)).toEqual([{ id: "x", name: "x" }]);
  });
});

describe("renderServerList", () => {
  test("links each server and escapes names", () => {
    const html = renderServerList([
      { id: "flashpoint-levant", name: "<Levant> & Co" },
    ]);
    expect(html).toContain('href="/s/flashpoint-levant/"');
    expect(html).toContain("&lt;Levant&gt; &amp; Co");
    expect(html).not.toContain("<Levant>");
  });

  test("says when no servers are configured", () => {
    expect(renderServerList([])).toContain("No servers configured");
  });
});
