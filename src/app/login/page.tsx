import { signupReturnPath } from "@/lib/auth/signup-state";
import { redirect } from "@/i18n/server";
import PublicLoginForm from "@/components/auth/PublicLoginForm";
import Footer from "@/components/layout/Footer";
import Header from "@/components/layout/Header";
import { getCurrentUserRole } from "@/lib/auth/customer";

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{
    reset?: string;
    returnTo?: string;
    next?: string;
  }>;
}) {
  const resolvedSearchParams = await searchParams;
  const { user, role } = await getCurrentUserRole();

  // Recovery never overwrites an unrelated existing login. Show the requested
  // sign-in screen after recovery while preserving that independent session.
  if (user && resolvedSearchParams?.reset !== "success") {
    return await redirect(role === "admin" ? "/admin" : "/account");
  }

  return (
    <>
      <Header />
      <main className="bg-background">
        <section className="page-container flex min-h-[calc(100vh-9rem)] items-center py-12 sm:py-16">
          <PublicLoginForm
            returnPath={signupReturnPath(resolvedSearchParams?.returnTo??resolvedSearchParams?.next)}
            initialMessage={
              resolvedSearchParams?.reset === "success"
                ? "Your password has been updated. Please sign in."
                : ""
            }
          />
        </section>
      </main>
      <Footer />
    </>
  );
}
