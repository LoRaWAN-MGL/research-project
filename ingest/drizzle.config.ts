import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  schemaFilter: ["ttn"],
  casing: "snake_case",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
