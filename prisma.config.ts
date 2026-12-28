// Prisma CLI config: schema path, migrations path, and the database URL from .env.
import "dotenv/config";
import { defineConfig } from "prisma/config";
import { MIGRATION_DATABASE_URL_NAMES } from "./scripts/migration-database-urls.mjs";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    // Migrations need a direct connection; the app uses the pooled DATABASE_URL. Vercel previews
    // get the Neon integration's DATABASE_URL_UNPOOLED instead of DIRECT_URL. .env.example ships
    // DIRECT_URL="", so an empty string must fall back too.
    url: MIGRATION_DATABASE_URL_NAMES.map((name) => process.env[name]).find(Boolean),
  },
});
