import { parsePage, pageRange, type PageRequest, type PageSearchParams } from "@/lib/pagination";
import { readPage } from "@/lib/pagination/query";
import "server-only";

import { requireAdminUser } from "@/lib/auth/customer";
import { getAdminCustomerDirectory } from "@/lib/customers/queries";
import { getEligibleMarketingRecipients } from "./audience";
import { DEFAULT_MARKETING_FILTERS, type MarketingCampaign, type MarketingCampaignDetail, type MarketingTemplate } from "./types";

export async function getMarketingDashboardData(params: PageSearchParams = {}) {
  const { supabase } = await requireAdminUser();
  const [templatesResult, campaignsResult, recipientsResult, customers, sentCampaigns, draftPage] = await Promise.all([
    supabase.from("marketing_templates").select("id,name,description,default_subject,default_preheader,default_headline,default_content,default_cta_text,default_cta_url,name_de,description_de,default_subject_de,default_preheader_de,default_headline_de,default_content_de,default_cta_text_de,is_active").order("created_at"),
    readPage<MarketingCampaign>(parsePage(params), page => supabase.from("marketing_campaigns").select("id,name,template_id,status,subject,preheader,headline,content,cta_text,cta_url,audience_filters,recipient_count,sent_at,created_at,updated_at", { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false }).range(...pageRange({ ...parsePage(params), page }))),
    supabase.from("marketing_campaign_recipients").select("id", { count: "exact", head: true }).eq("status", "sent"),
    getAdminCustomerDirectory(),
    supabase.from("marketing_campaigns").select("id", { count: "exact", head: true }).eq("status", "sent"),
    readPage<MarketingCampaign>(parsePage(params, "draft_"), page => supabase.from("marketing_campaigns").select("*", { count: "exact" }).eq("status", "draft").order("created_at", { ascending: false }).order("id", { ascending: false }).range(...pageRange({ ...parsePage(params, "draft_"), page }))),
  ]);

  if (templatesResult.error) throw new Error(`Unable to load marketing templates: ${templatesResult.error.message}`);
  if (recipientsResult.error) throw new Error(`Unable to load campaign totals: ${recipientsResult.error.message}`);

  if (sentCampaigns.error) throw new Error("Unable to load campaign totals.");
  const campaigns = campaignsResult.items;
  return {
    templates: (templatesResult.data ?? []) as MarketingTemplate[],
    campaigns,
    subscribers: getEligibleMarketingRecipients(customers, DEFAULT_MARKETING_FILTERS).length,
    campaignPage: campaignsResult,
    draftPage,
    campaignsSent: sentCampaigns.count ?? 0,
    emailsSent: recipientsResult.count ?? 0,
    customers,
  };
}

export async function getMarketingCampaignDetail(campaignId: string, request: PageRequest = { page: 1, pageSize: 20 }): Promise<MarketingCampaignDetail | null> {
  const { supabase } = await requireAdminUser();
  const size = parsePage({ page: String(request.page), pageSize: String(request.pageSize) });
  const [campaignResult, recipientPage, sent, failed, skipped] = await Promise.all([
    supabase.from("marketing_campaigns").select("id,name,template_id,status,subject,preheader,headline,content,cta_text,cta_url,audience_filters,recipient_count,sent_at,created_at,updated_at,marketing_templates(name)").eq("id", campaignId).maybeSingle(),
    readPage<Record<string, unknown>>(size, page => supabase.from("marketing_campaign_recipients").select("id,customer_id,email_snapshot,status,sent_at,failure_reason,customers(full_name)", { count: "exact" }).eq("campaign_id", campaignId).order("created_at").order("id").range(...pageRange({ ...size, page }))),
    ...["sent", "failed", "skipped"].map(status => supabase.from("marketing_campaign_recipients").select("id", { count: "exact", head: true }).eq("campaign_id", campaignId).eq("status", status)),
  ]);
  if (campaignResult.error || sent.error || failed.error || skipped.error) throw new Error("Unable to load campaign.");
  if (!campaignResult.data) return null;
  const campaign = campaignResult.data;
  return {
    ...(campaign as unknown as MarketingCampaign),
    template_name: (campaign.marketing_templates as unknown as { name: string } | null)?.name ?? "Custom Campaign",
    sent_count: sent.count ?? 0, failed_count: failed.count ?? 0, skipped_count: skipped.count ?? 0,
    recipientPage: { page: recipientPage.page, pageSize: recipientPage.pageSize, total: recipientPage.total },
    recipients: recipientPage.items.map(row => ({ id: String(row.id), name: (row.customers as { full_name: string } | null)?.full_name ?? "Customer", email: String(row.email_snapshot), status: String(row.status), sent_at: row.sent_at as string | null, failure_reason: row.failure_reason as string | null })),
  };
}
