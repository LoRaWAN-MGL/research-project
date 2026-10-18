import { existsSync } from "node:fs";
import { z } from "zod";

// Node 20.12+ can read .env itself. Real environment variables win over the file.
if (existsSync(".env")) process.loadEnvFile(".env");

const ttnSchema = z.object({
  baseUrl: z.url(),
  mqttUrl: z.string().regex(/^mqtts?:\/\//),
  applicationId: z.string().min(1),
  tenantId: z.string().min(1),
  apiKey: z.string().min(10, "TTN_API_KEY is missing or too short"),
});

export type TtnConfig = z.infer<typeof ttnSchema>;

export function loadTtnConfig(env: NodeJS.ProcessEnv = process.env): TtnConfig {
  return ttnSchema.parse({
    baseUrl: env.TTN_BASE_URL ?? "https://eu1.cloud.thethings.network",
    mqttUrl: env.TTN_MQTT_URL ?? "mqtts://eu1.cloud.thethings.network:8883",
    applicationId: env.TTN_APPLICATION_ID,
    tenantId: env.TTN_TENANT_ID ?? "ttn",
    apiKey: env.TTN_API_KEY,
  });
}

export function loadRawDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.RAW_DIR ?? "./data/raw";
}

export function loadPageSize(env: NodeJS.ProcessEnv = process.env): number {
  return z.coerce.number().int().min(1).max(1000).parse(env.PAGE_SIZE ?? "200");
}

export function loadBackfillSettings(env: NodeJS.ProcessEnv = process.env) {
  return {
    intervalSec: z.coerce.number().int().min(30).parse(env.BACKFILL_INTERVAL_SEC ?? "900"),
    // Used only on the very first run; TTN storage keeps roughly 24 h.
    initialWindow: z.string().regex(/^\d+[hm]$/).parse(env.BACKFILL_INITIAL_WINDOW ?? "24h"),
  };
}

export interface ApiSettings {
  apiKey: string;
  host: string;
  port: number;
}

/**
 * The read API is enabled only when API_KEY is set, so it can never start unprotected.
 * Default bind is localhost; in Docker set API_HOST=0.0.0.0 and publish the port deliberately.
 */
export function loadApiSettings(env: NodeJS.ProcessEnv = process.env): ApiSettings | null {
  if (!env.API_KEY) return null;
  return {
    apiKey: z.string().min(16, "API_KEY must be at least 16 characters").parse(env.API_KEY),
    host: env.API_HOST ?? "127.0.0.1",
    port: z.coerce.number().int().min(1).max(65535).parse(env.API_PORT ?? "3000"),
  };
}

export function loadDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return z.string().min(1, "DATABASE_URL is not set").parse(env.DATABASE_URL);
}

/** MQTT username and the path segment in topics: `<application-id>@<tenant-id>`. */
export function mqttUser(cfg: TtnConfig): string {
  return `${cfg.applicationId}@${cfg.tenantId}`;
}
