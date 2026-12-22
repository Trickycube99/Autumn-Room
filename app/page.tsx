import { Button } from "@/components/ui/button";
import { getAppVersion } from "@/lib/env";

export default function HomePage() {
  const version = getAppVersion();

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col justify-center gap-6 px-4 py-12 sm:px-8">
      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
          Autumn Room POS Platform
        </h1>
        <p className="max-w-xl text-base text-muted-foreground">
          WP-00 repository and tooling skeleton. Business modules are added in later packages.
        </p>
      </header>

      <section
        aria-label="Build info"
        className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card p-4 text-sm"
      >
        <span className="font-medium">Version</span>
        <code className="rounded bg-secondary px-2 py-0.5 font-mono text-secondary-foreground">
          {version}
        </code>
        <span className="text-muted-foreground">Local workspace</span>
      </section>

      <div>
        <Button asChild>
          <a href="/health">Inspect /health</a>
        </Button>
      </div>
    </main>
  );
}
