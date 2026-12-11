import { execFileSync } from "node:child_process";
import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig, type Plugin } from "vite";

// Bun bundles the page scripts into public/, which Vite copies into the assets.
const buildClient: Plugin = {
  name: "build-client",
  buildStart() {
    const isClient = this.environment.name === "client";
    if (isClient) {
      execFileSync("bun", ["run", "build"], { stdio: "inherit" });
    }
  },
};

export default defineConfig({
  plugins: [buildClient, cloudflare()],
});
