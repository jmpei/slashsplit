import { SwaggerUi } from "./swagger-ui";

export const metadata = { title: "SlashSplit API" };

export default function ApiDocsPage() {
  return (
    <main className="w-full flex-1 bg-white text-zinc-900">
      <SwaggerUi />
    </main>
  );
}
