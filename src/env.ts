import type { ConfigEnv } from "./config";

export interface Env extends ConfigEnv {
  SERVER: DurableObjectNamespace;
  MUSIC: R2Bucket;
  ASSETS: Fetcher;
}
