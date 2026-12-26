import { manageSubscription } from "@/lib/admin-calendar/api";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ action: string }> };
async function handle(request: Request, { params }: Context) {
  return manageSubscription(request, (await params).action);
}
export { handle as GET, handle as POST };
