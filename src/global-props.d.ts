// Types `exports` from "cloudflare:workers". DJServer is listed in
// durableNamespaces because cloudflare.config.ts gives it SQLite storage.
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import("./worker");
    durableNamespaces: "DJServer";
  }
}
