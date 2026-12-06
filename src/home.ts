// The home page: a list of servers to pick from.

import type { ServerListing } from "./config";

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderServerList(servers: ServerListing[]): string {
  const items = servers
    .map(
      (s) =>
        `<li><a class="menu-item" href="/s/${encodeURIComponent(s.id)}/">${escapeHtml(s.name)}</a></li>`,
    )
    .join("\n        ");
  const list =
    servers.length === 0
      ? `<p class="muted center">No servers configured</p>`
      : `<ul class="server-list">\n        ${items}\n      </ul>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>DCS DJ</title>
    <link rel="stylesheet" href="/style.css" />
  </head>
  <body>
    <div class="backdrop" aria-hidden="true">
      <div class="panel panel-far"></div>
      <canvas id="wave-far" class="wave wave-far"></canvas>
      <canvas id="wave-near" class="wave wave-near"></canvas>
    </div>
    <header class="topbar">
      <h1>DCS DJ</h1>
    </header>
    <main class="menu">
      <h2 class="menu-heading">Select server</h2>
      ${list}
    </main>
    <script type="module" src="/backdrop.js"></script>
  </body>
</html>
`;
}
