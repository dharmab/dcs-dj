import type { ConfigEnv } from "./config";

export interface Env extends ConfigEnv {
  MUSIC: R2Bucket;
  ASSETS: Fetcher;
}
