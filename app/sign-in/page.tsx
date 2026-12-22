import { redirect } from "next/navigation";
import { SignInForm } from "@/components/auth/sign-in-form";
import { isTrustedDeviceSessionEnabled } from "@/lib/env";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const { user } = await getCurrentUser();
  if (user) {
    redirect("/");
  }

  const params = await searchParams;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-4 py-12">
      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Autumn Room</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Staff sign in</h1>
        <p className="text-sm text-muted-foreground">
          Sign in with your individual account. Shared logins are not permitted.
        </p>
      </header>

      <div className="rounded-md border border-border bg-card p-6">
        <SignInForm
          initialReason={params.reason}
          trustedDeviceEnabled={isTrustedDeviceSessionEnabled()}
        />
      </div>
    </main>
  );
}
