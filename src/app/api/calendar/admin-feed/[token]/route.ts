import { adminFeed } from "@/lib/admin-calendar/feed";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  return adminFeed((await params).token);
}
