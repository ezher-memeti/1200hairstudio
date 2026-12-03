import { customerFeed } from "@/lib/customer-calendar/feed";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  return customerFeed((await params).token);
}
