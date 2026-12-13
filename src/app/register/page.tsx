import { signupState, signupReturnPath } from "@/lib/auth/signup-state";
import { redirect } from "@/i18n/server";
import PublicRegisterForm from "@/components/auth/PublicRegisterForm";
import Footer from "@/components/layout/Footer";
import Header from "@/components/layout/Header";
import { getCurrentUserRole } from "@/lib/auth/customer";

export default async function RegisterPage({searchParams}:{searchParams?:Promise<{returnTo?:string;next?:string;verify?:string}>}) {
  const query=await searchParams;
  const { user, role } = await getCurrentUserRole();

  if (user && (role === "admin" || !(await signupState(user.id)).required)) {
    return await redirect(role === "admin" ? "/admin" : "/account");
  }

  return (
    <>
      <Header />
      <main className="bg-background">
        <section className="page-container flex min-h-[calc(100vh-9rem)] items-center py-12 sm:py-16">
          <PublicRegisterForm initialEmailStep={query?.verify==="email"} returnPath={signupReturnPath(query?.returnTo??query?.next)}/>
        </section>
      </main>
      <Footer />
    </>
  );
}
