import { pino } from "pino";

export const log = pino({
  level: process.env.LOG_LEVEL ?? "info",
  // Never let credentials reach the logs, even if a config object gets logged by mistake.
  redact: ["apiKey", "*.apiKey", "password", "*.password", "databaseUrl", "*.databaseUrl"],
});
