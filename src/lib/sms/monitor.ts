import "server-only";
import { getCurrentUserRole } from "@/lib/auth/customer";
import { createAdminClient } from "@/lib/supabase/admin";
import { smsConfiguration } from "./config";
import { smsBody, smsReply } from "./http";
import { smsKinds, uuidPattern } from "./types";
import { safeLogDetails } from "@/lib/logging";
const statuses = [
  "PENDING",
  "PROCESSING",
  "QUEUED",
  "SENT",
  "DELIVERED",
  "UNDELIVERED",
  "FAILED",
  "CANCELLED",
  "SKIPPED",
  "SIMULATED",
  "DELIVERY_UNKNOWN",
  "PROBLEMS",
];
export async function smsMonitor(request: Request) {
  try {
    const { user, role } = await getCurrentUserRole();
    if (!user)
      return smsReply({ success: false, code: "unauthenticated" }, 401);
    if (role !== "admin")
      return smsReply({ success: false, code: "forbidden" }, 403);
    const db = createAdminClient(),
      config = smsConfiguration();
    if (request.method === "POST") {
      let body;
      try {
        body = await smsBody(request);
      } catch {
        return smsReply({ success: false, code: "invalid_request" }, 400);
      }
      if (
        Object.keys(body).sort().join(",") !== "confirmed,id" ||
        body.confirmed !== true ||
        typeof body.id !== "string" ||
        !uuidPattern.test(body.id)
      )
        return smsReply({ success: false, code: "invalid_request" }, 400);
      if (config.environment !== "production" || config.localLive)
        return smsReply({ success: false, code: "disabled" }, 409);
      const { data: wait, error: rateError } = await db.rpc(
        "consume_auth_form_bucket",
        { p_key: `sms:retry:${user.id}`, p_limit: 5 },
      );
      if (rateError) throw rateError;
      if (typeof wait !== "number" || wait > 0)
        return smsReply({ success: false, code: "rate_limited" }, 429);
      const { data, error } = await db.rpc("sms_monitor_retry", {
        p_id: body.id,
        p_actor: user.id,
        p_environment: config.environment,
      });
      if (error) throw error;
      return smsReply(
        { success: !!data, code: data ? "retry_queued" : "retry_ineligible" },
        data ? 200 : 409,
      );
    }
    const params = new URL(request.url).searchParams;
    if (
      [...params.keys()].some(
        (k) =>
          ![
            "id",
            "page",
            "pageSize",
            "search",
            "status",
            "kind",
            "language",
            "from",
            "to",
            "customer",
          ].includes(k),
      )
    )
      return smsReply({ success: false, code: "invalid_request" }, 400);
    if (params.has("id")) {
      const id = params.get("id")!;
      if (!uuidPattern.test(id))
        return smsReply({ success: false, code: "invalid_request" }, 400);
      const { data, error } = await db.rpc("sms_monitor_detail", {
        p_id: id,
        p_environment: config.environment,
      });
      if (error) throw error;
      return data
        ? smsReply({ success: true, item: data })
        : smsReply({ success: false, code: "not_found" }, 404);
    }
    const page = Number(params.get("page") ?? 1),
      size = Number(params.get("pageSize") ?? 20);
    const filters = Object.fromEntries(
      ["search", "status", "kind", "language", "from", "to", "customer"].map(
        (k) => [k, params.get(k) ?? ""],
      ),
    );
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000 ||
      ![10, 20, 50].includes(size) ||
      filters.search.length > 100 ||
      (filters.status && !statuses.includes(filters.status)) ||
      (filters.kind && ![...smsKinds, "series"].includes(filters.kind)) ||
      (filters.language && !["de", "en"].includes(filters.language)) ||
      (filters.customer && !uuidPattern.test(filters.customer)) ||
      [filters.from, filters.to].some(
        (v) =>
          v &&
          (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v))),
      ) ||
      (filters.from && filters.to && filters.from > filters.to)
    )
      return smsReply({ success: false, code: "invalid_request" }, 400);
    const { data, error } = await db.rpc("sms_monitor", {
      p_environment: config.environment,
      p_filters: filters,
      p_page: page,
      p_size: size,
    });
    if (error) throw error;
    return smsReply({ success: true, ...data, page, pageSize: size });
  } catch (error) {
    console.warn("SMS MONITOR REQUEST FAILED", safeLogDetails(error));
    return smsReply({ success: false, code: "unavailable" }, 503);
  }
}
