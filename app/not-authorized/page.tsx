import Link from "next/link";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { Button } from "@/components/ui/button";

export default function NotAuthorizedPage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center gap-6 px-4 py-12">
      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">
          Access denied (403)
        </p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Not authorized</h1>
        <p className="text-base text-muted-foreground">
          Your role does not have permission to view or perform this action. Contact the owner if
          you need access.
        </p>
      </header>

      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <Link href="/">Return home</Link>
        </Button>
        <SignOutButton />
      </div>
    </main>
  );
}
