// Vercel builds previews with NODE_ENV=production, so VERCEL_ENV decides whenever it is set.
export function isNonProduction(nodeEnv: string | undefined, vercelEnv: string | undefined): boolean {
  if (vercelEnv) return vercelEnv === "preview" || vercelEnv === "development";
  return nodeEnv !== "production";
}
