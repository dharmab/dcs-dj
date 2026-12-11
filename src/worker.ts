import { exports } from "cloudflare:workers";
import { serveAudio } from "./audio";
import { cookieName, readCookie, verifyToken } from "./auth";
import { getAccessPassword, getServerConfig, listServers } from "./config";
import type { Env } from "./env";
import { renderServerList } from "./home";

export { DJServer } from "./server";

async function isAuthenticated(
  request: Request,
  env: Env,
  serverId: string,
): Promise<boolean> {
  const password = getAccessPassword(env, serverId);
  const token = readCookie(request, cookieName(serverId));
  if (!password || !token) {
    return false;
  }
  return verifyToken(token, password, serverId);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const match = /^\/s\/([^/]+)(\/.*)?$/.exec(url.pathname);
    if (!match) {
      if (url.pathname === "/") {
        return new Response(renderServerList(listServers(env)), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return env.ASSETS.fetch(request);
    }

    const serverId = match[1]!;
    const rest = match[2] ?? "";
    const config = getServerConfig(env, serverId);
    if (!config) {
      return new Response("Unknown server.", { status: 404 });
    }
    if (rest === "") {
      return Response.redirect(new URL(`/s/${serverId}/`, url).toString(), 302);
    }
    if (rest === "/") {
      const page = await env.ASSETS.fetch(
        new Request(new URL("/", url), request),
      );
      const name = config.name ?? serverId;
      // HTMLRewriter escapes text set with setInnerContent.
      return new HTMLRewriter()
        .on("#server-name", {
          element: (e) => void e.setInnerContent(name),
        })
        .on("title", {
          element: (e) => void e.setInnerContent(`DCS DJ ${name}`),
        })
        .transform(page);
    }

    const stub = exports.DJServer.get(exports.DJServer.idFromName(serverId));
    const forward = (req: Request) => {
      const headers = new Headers(req.headers);
      headers.set("X-Server-Id", serverId);
      return stub.fetch(new Request(req, { headers }));
    };

    if (rest === "/login" && request.method === "POST") {
      return forward(request);
    }
    if (rest === "/session") {
      const ok = await isAuthenticated(request, env, serverId);
      return new Response(null, { status: ok ? 204 : 401 });
    }

    const authenticated = await isAuthenticated(request, env, serverId);
    if (rest === "/ws") {
      if (!authenticated) {
        return new Response("unauthorized", { status: 401 });
      }
      return forward(request);
    }
    if (rest.startsWith("/audio/")) {
      if (!authenticated) {
        return new Response("unauthorized", { status: 401 });
      }
      const isReadMethod =
        request.method === "GET" || request.method === "HEAD";
      if (!isReadMethod) {
        return new Response("method not allowed", { status: 405 });
      }
      return serveAudio(request, env.MUSIC, rest.slice("/audio/".length));
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
