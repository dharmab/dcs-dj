import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

export default defineConfig({
  accountId: "c642399b3c7c1f5c8137ce701698d0f3",
  worker: {
    name: "dcs-dj",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint,
    // Deploys create the DNS record and certificate for the custom domain.
    domains: ["music.8492sqdn.net"],
    workersDev: false,
    // Without a custom domain, delete "domains" and "workersDev" above and uncomment
    // this line to serve the site at https://dcs-dj.<your-subdomain>.workers.dev.
    // workersDev: true,
    previewUrls: false,
    observability: { enabled: true },
    assets: { runWorkerFirst: true },
    env: {
      // Server ID (used in the URL /s/<server-id>/) to Tacview real-time telemetry address.
      // Each server needs two secrets: ACCESS_PASSWORD_<ID> and, if Tacview has a password,
      // TACVIEW_PASSWORD_<ID>. <ID> is the server ID in uppercase with "-" replaced by "_".
      SERVERS: bindings.json({
        // DCS server dcs.8492sqdn.net
        "8492sqdn": {
          name: "8492sqdn.net",
          tacviewHost: "acmi.8492sqdn.net",
          tacviewPort: 42674,
        },
        // Lima Kilo's Flashpoint Levant server
        "flashpoint-levant": {
          name: "Flashpoint Levant",
          tacviewHost: "eu.limakilo.net",
          tacviewPort: 42674,
        },
      }),
      // Overrides for the defaults in src/config.ts. A server entry can also contain a "settings" object.
      SETTINGS: bindings.json({}),
      MUSIC: bindings.r2({ name: "music-awndj" }),
      ASSETS: bindings.assets(),
    },
    exports: {
      DJServer: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
