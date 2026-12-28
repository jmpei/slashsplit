// Where Prisma looks for the migration database URL, first one set wins. DATABASE_URL_UNPOOLED is the
// Neon integration's name. vercel-build.mjs checks every one of them against the production host.
export const MIGRATION_DATABASE_URL_NAMES = ["DIRECT_URL", "DATABASE_URL_UNPOOLED", "DATABASE_URL"];
