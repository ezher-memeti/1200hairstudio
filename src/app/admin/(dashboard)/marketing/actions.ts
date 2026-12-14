"use server";

import { textFor } from "@/i18n/text";
import { safeLogDetails } from "@/lib/logging";
import { marketingDeliveryMessage } from "@/lib/marketing/delivery-errors";
import { contentPayload } from "@/i18n/content-editing";
import { isLocale, type Locale } from "@/i18n/config";
import { revalidatePath } from "next/cache";
import { requireAdminUser } from "@/lib/auth/customer";
import { canReceiveMarketingEmail, isValidEmail } from "@/lib/customers/marketing-consent";
import { getAdminCustomerDirectory } from "@/lib/customers/queries";
import type { CustomerRecord } from "@/lib/customers/types";
import { sendGmailMessage } from "@/lib/email/gmail";
import { sendMarketingEmail } from "@/lib/email/marketing";
import { getEligibleMarketingRecipients } from "@/lib/marketing/audience";
import { getLocale } from "next-intl/server";
import { notificationLocale } from "@/i18n/config";
import { buildMarketingCampaignEmail, resolveMarketingContent } from "@/lib/marketing/email-template";
import { getMarketingCampaignDetail } from "@/lib/marketing/queries";
import type { MarketingAudienceFilters, MarketingEmailContent, MarketingTemplateInput } from "@/lib/marketing/types";

type ActionResult = { success: true; message: string; campaignId?: string; templateId?: string } | { success: false; message: string; campaignId?: string };

function clean(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function validateContent(input: MarketingEmailContent, locale: Locale = "en"): MarketingEmailContent {
  const content = {
    campaignName: clean(input.campaignName, 120), templateId: clean(input.templateId, 80) || null,
    translations: input.translations?.de ? { de: { subject: clean(input.translations.de.subject, 160), preheader: clean(input.translations.de.preheader, 200), headline: clean(input.translations.de.headline, 180), content: clean(input.translations.de.content, 5000), ctaText: clean(input.translations.de.ctaText, 80) } } : undefined,
    subject: clean(input.subject, 160), preheader: clean(input.preheader, 200), headline: clean(input.headline, 180),
    content: clean(input.content, 5000), ctaText: clean(input.ctaText, 80), ctaUrl: clean(input.ctaUrl, 500),
  };
  const localized = resolveMarketingContent(content, locale);
  if (!content.campaignName || !localized.subject || !localized.headline || !localized.content) throw Object.assign(new Error("Campaign name, subject, headline and content are required."), { code: "marketing_content_required" });
  if (/[\r\n]/.test(localized.subject)) throw Object.assign(new Error("Subject must be a single line."), { code: "marketing_subject_invalid" });
  if (content.ctaUrl) {
    try { const url = new URL(content.ctaUrl); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error(); }
    catch { throw Object.assign(new Error("CTA URL must begin with http:// or https://."), { code: "marketing_cta_invalid" }); }
  }
  return content;
}

function validateTemplate(input: MarketingTemplateInput) {
  const template = {
    name: clean(input.name, 120),
    description: clean(input.description, 500),
    subject: clean(input.subject, 160),
    preheader: clean(input.preheader, 200),
    headline: clean(input.headline, 180),
    content: clean(input.content, 5000),
    ctaText: clean(input.ctaText, 80),
    ctaUrl: clean(input.ctaUrl, 500),
  };
  if (!template.name || !template.subject || !template.headline || !template.content) throw new Error("Template name, subject, headline and content are required.");
  if (template.ctaUrl && !/^https?:\/\//i.test(template.ctaUrl)) throw new Error("CTA URL must begin with http:// or https://.");
  return template;
}

export async function saveMarketingTemplate(input: MarketingTemplateInput, templateId?: string, locale: Locale = "en"): Promise<ActionResult> {
  try {
    const { supabase } = await requireAdminUser();
    if (!isLocale(locale)) throw new Error("Invalid content language.");
    if (!templateId && (!input.name.trim() || !input.subject.trim() || !input.headline.trim() || !input.content.trim())) throw new Error("Complete the required English source fields before creating this item.");
    const active = locale === "de" ? { ...input, ...Object.fromEntries(["name", "description", "subject", "preheader", "headline", "content", "ctaText"].map(key => [key, input.german?.[key] ?? ""])) } : input;
    const validatedActive = validateTemplate(active);
    const template = locale === "en" || !templateId ? validateTemplate(input) : input;
    const payload = contentPayload({
      name: clean(template.name, 120),
      description: template.description || null,
      default_subject: template.subject,
      default_preheader: template.preheader || null,
      default_headline: template.headline,
      default_content: template.content,
      default_cta_text: template.ctaText || null,
      default_cta_url: template.ctaUrl || null,
      ...(!templateId ? { is_active: true } : {}),
    }, ["name", "description", "default_subject", "default_preheader", "default_headline", "default_content", "default_cta_text"], locale, { name: locale === "de" ? validatedActive.name : clean(input.german?.name, 120), description: locale === "de" ? validatedActive.description : clean(input.german?.description, 500), default_subject: locale === "de" ? validatedActive.subject : clean(input.german?.subject, 160), default_preheader: locale === "de" ? validatedActive.preheader : clean(input.german?.preheader, 200), default_headline: locale === "de" ? validatedActive.headline : clean(input.german?.headline, 180), default_content: locale === "de" ? validatedActive.content : clean(input.german?.content, 5000), default_cta_text: locale === "de" ? validatedActive.ctaText : clean(input.german?.ctaText, 80) }, !templateId);

    if (templateId !== undefined) {
      const normalizedTemplateId = clean(templateId, 80);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalizedTemplateId)) {
        return { success: false, message: "The template identifier is invalid." };
      }

      const { data: existingTemplate, error: lookupError } = await supabase
        .from("marketing_templates")
        .select("id")
        .eq("id", normalizedTemplateId)
        .maybeSingle();
      if (lookupError) {
        console.error("Marketing template update lookup failed", safeLogDetails({ operation: "update", templateId: normalizedTemplateId, error: lookupError }));
        return { success: false, message: "Template was not found or could not be updated." };
      }
      if (!existingTemplate) return { success: false, message: "Template was not found or could not be updated." };

      const { data: updatedTemplate, error: updateError } = await supabase
        .from("marketing_templates")
        .update(payload)
        .eq("id", normalizedTemplateId)
        .select()
        .single();
      if (updateError || !updatedTemplate) {
        console.error("Marketing template update failed", safeLogDetails({ operation: "update", templateId: normalizedTemplateId, error: updateError }));
        return { success: false, message: "Template was not found or could not be updated." };
      }

      revalidatePath("/admin/marketing");
      return { success: true, templateId: normalizedTemplateId, message: "Template updated." };
    }

    const { data: createdTemplate, error: insertError } = await supabase
      .from("marketing_templates")
      .insert(payload)
      .select()
      .single();
    if (insertError || !createdTemplate) {
      console.error("Marketing template creation failed", safeLogDetails({ operation: "create", error: insertError }));
      return { success: false, message: "Template could not be created." };
    }

    revalidatePath("/admin/marketing");
    return { success: true, templateId: createdTemplate.id as string, message: "Template created." };
  } catch (error) {
    console.error("Marketing template validation or authorization failed", safeLogDetails(error));
    return { success: false, message: error instanceof Error ? error.message : "Unable to save template." };
  }
}

export async function deleteMarketingTemplate(templateId: string): Promise<ActionResult> {
  try {
    const { supabase } = await requireAdminUser();
    const id = clean(templateId, 80);
    if (!id) return { success: false, message: "Template is required." };
    const { error } = await supabase.from("marketing_templates").delete().eq("id", id);
    if (error) throw error;
    revalidatePath("/admin/marketing");
    return { success: true, message: "Template deleted. Existing campaigns were not changed." };
  } catch (error) {
    console.error("Unable to delete marketing template", safeLogDetails(error));
    return { success: false, message: "Unable to delete this template. It may still be referenced by an existing campaign." };
  }
}

function campaignPayload(content: MarketingEmailContent, filters: MarketingAudienceFilters, createdBy: string) {
  return { name: content.campaignName, template_id: content.templateId, subject: content.subject, preheader: content.preheader || null, headline: content.headline, content: content.content, cta_text: content.ctaText || null, cta_url: content.ctaUrl || null, audience_filters: { ...filters, localized_content: content.translations }, created_by: createdBy };
}

export async function previewMarketingAudience(filters: MarketingAudienceFilters) {
  await requireAdminUser();
  const customers = await getAdminCustomerDirectory();
  return getEligibleMarketingRecipients(customers, filters);
}

export async function saveMarketingDraft(input: MarketingEmailContent, filters: MarketingAudienceFilters, campaignId?: string, locale: Locale = "en"): Promise<ActionResult> {
  try {
    const { supabase, user } = await requireAdminUser();
    if (!isLocale(locale)) throw new Error("Invalid content language.");
    const content = validateContent(input);
    if (locale === "de") validateContent({ ...content, ...content.translations?.de });
    const payload: Record<string, unknown> = { ...campaignPayload(content, filters, user.id), status: "draft", recipient_count: 0 };
    let expectedUpdatedAt: string | null = null;
    if (campaignId) {
      const { data: existingDraft, error: lookupError } = await supabase.from("marketing_campaigns").select("id,status,audience_filters,updated_at").eq("id", campaignId).maybeSingle();
      if (lookupError) throw lookupError;
      if (!existingDraft || existingDraft.status !== "draft") return { success: false, message: "This draft was not found or can no longer be edited." };
      expectedUpdatedAt = existingDraft.updated_at;
      if (locale === "de") {
        for (const field of ["subject", "preheader", "headline", "content", "cta_text"]) delete payload[field];
      } else {
        payload.audience_filters = { ...filters, localized_content: existingDraft.audience_filters?.localized_content };
      }
    }
    const query = campaignId
      ? supabase.from("marketing_campaigns").update(payload).eq("id", campaignId).eq("status", "draft").eq("updated_at", expectedUpdatedAt).select("id").maybeSingle()
      : supabase.from("marketing_campaigns").insert(payload).select("id").single();
    const { data, error } = await query;
    if (error) throw error;
    if (!data) return { success: false, message: "This draft was not found or could not be updated." };
    revalidatePath("/admin/marketing");
    return { success: true, message: "Campaign draft saved.", campaignId: data.id };
  } catch (error) { return { success: false, message: error instanceof Error ? error.message : "Unable to save campaign." }; }
}

export async function deleteMarketingDraft(campaignId: string): Promise<ActionResult> {
  try {
    const { supabase } = await requireAdminUser();
    const id = clean(campaignId, 80);
    if (!id) return { success: false, message: "Campaign draft is required." };
    const { data, error } = await supabase.from("marketing_campaigns").delete().eq("id", id).eq("status", "draft").select("id").maybeSingle();
    if (error) throw error;
    if (!data) return { success: false, message: "This draft was not found or can no longer be deleted." };
    revalidatePath("/admin/marketing");
    return { success: true, message: "Campaign draft deleted." };
  } catch (error) {
    console.error("Unable to delete marketing draft", safeLogDetails(error));
    return { success: false, message: "The campaign draft could not be deleted." };
  }
}

export async function sendMarketingTest(input: MarketingEmailContent, contentLocale?: Locale): Promise<ActionResult> {
  let stage: "authorization" | "validation" | "rendering" | "delivery" = "authorization";
  let locale: Locale = "de";
  try {
    const { user } = await requireAdminUser();
    locale = contentLocale ?? (await getLocale() === "en" ? "en" : "de");
    stage = "validation";
    if (!isLocale(locale)) throw Object.assign(new Error("Invalid content language."), { code: "marketing_locale_invalid" });
    const content = resolveMarketingContent(validateContent(input, locale), locale);
    if (!isValidEmail(user.email)) throw Object.assign(new Error("Invalid admin recipient."), { code: "marketing_recipient_invalid" });
    stage = "rendering";
    const email = buildMarketingCampaignEmail(content, locale);
    stage = "delivery";
    await sendGmailMessage({ to: user.email!.trim(), subject: `[TEST] ${content.subject}`, html: email.html, text: email.text });
    return { success: true, message: `Test email sent to ${user.email}.` };
  } catch (error) {
    if (stage === "authorization") console.error("Marketing test authorization failed", safeLogDetails(error));
    else if (stage === "validation") console.error("Marketing test validation failed before Gmail submission", safeLogDetails(error));
    else if (stage === "rendering") console.error("Marketing test rendering failed before Gmail submission", safeLogDetails(error));
    else console.error("Marketing test Gmail submission failed", safeLogDetails(error));
    return { success: false, message: marketingDeliveryMessage(error, await getLocale(), stage) };
  }
}

export async function sendMarketingCampaign(input: MarketingEmailContent, filters: MarketingAudienceFilters, selectedCustomerIdsOrCampaignId: string[] | string | undefined, campaignIdArgument?: string): Promise<ActionResult> {
  let activeCampaignId: string | null = null;
  try {
    const selectedCustomerIds = Array.isArray(selectedCustomerIdsOrCampaignId) ? selectedCustomerIdsOrCampaignId : [];
    const campaignId = Array.isArray(selectedCustomerIdsOrCampaignId) ? campaignIdArgument : selectedCustomerIdsOrCampaignId;
    const { supabase, user } = await requireAdminUser();
    const content = validateContent(input, input.subject?.trim() && input.headline?.trim() && input.content?.trim() ? "en" : "de");
    if (campaignId) {
      const { data: existingDraft, error: draftError } = await supabase.from("marketing_campaigns").select("id,status").eq("id", campaignId).maybeSingle();
      if (draftError) throw draftError;
      if (!existingDraft || existingDraft.status !== "draft") return { success: false, message: "This campaign was already sent or can no longer be processed." };
    }
    const customers = await getAdminCustomerDirectory();
    const eligible = getEligibleMarketingRecipients(customers, filters);
    const eligibleCustomerIds = new Set(eligible.map((recipient) => recipient.id));
    const selectedIds = Array.from(new Set(selectedCustomerIds.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim())));
    if (!selectedIds.length) return { success: false, message: "Select at least one eligible recipient before sending." };
    const eligibleSelectedIds = selectedIds.filter(id => eligibleCustomerIds.has(id));
    if (eligibleSelectedIds.length) {
      const { data: recipients, error: localeError } = await supabase.from("customers").select("id,preferred_locale").in("id", eligibleSelectedIds);
      if (localeError) throw localeError;
      for (const recipient of recipients ?? []) validateContent(content, notificationLocale(recipient.preferred_locale, null));
    }
    const payload = { ...campaignPayload(content, filters, user.id), status: "sending", recipient_count: selectedIds.length };
    const campaignQuery = campaignId ? supabase.from("marketing_campaigns").update(payload).eq("id", campaignId).eq("status", "draft").select("id").maybeSingle() : supabase.from("marketing_campaigns").insert(payload).select("id").single();
    const { data: campaign, error: campaignError } = await campaignQuery;
    if (campaignError || !campaign) throw campaignError ?? new Error("Campaign draft was not found or could not be prepared for sending.");
    activeCampaignId = campaign.id;

    let sent = 0, failed = 0, skipped = 0, trackedRecipients = 0;
    let lastFailure: unknown = null;
    const processedEmails = new Set<string>();
    for (const customerId of selectedIds) {
      const { data: freshCustomer, error: customerError } = await supabase.from("customers").select("*").eq("id", customerId).maybeSingle();
      if (customerError || !freshCustomer || !isValidEmail(freshCustomer.email)) {
        skipped += 1;
        console.error("Selected marketing recipient could not be loaded with a valid email", safeLogDetails({ campaignId: campaign.id, error: customerError }));
        continue;
      }

      const emailSnapshot = freshCustomer.email.trim().toLowerCase();
      if (processedEmails.has(emailSnapshot)) { skipped += 1; continue; }
      const campaignCustomer = {
        ...freshCustomer,
        email: emailSnapshot,
      } as CustomerRecord;
      let status = "pending";
      const { data: row, error: rowError } = await supabase.from("marketing_campaign_recipients").insert({
        campaign_id: campaign.id,
        customer_id: campaignCustomer.id,
        email_snapshot: emailSnapshot,
        status,
      }).select("id").single();
      if (rowError || !row) { failed += 1; console.error("Unable to create campaign recipient", safeLogDetails(rowError)); continue; }
      trackedRecipients += 1;
      if (!eligibleCustomerIds.has(customerId) || !canReceiveMarketingEmail(campaignCustomer)) {
        const { error: skippedUpdateError } = await supabase.from("marketing_campaign_recipients").update({ status: "skipped", sent_at: null, failure_reason: null }).eq("id", row.id);
        if (skippedUpdateError) console.error("Unable to mark marketing recipient skipped", safeLogDetails({ recipientId: row.id, error: skippedUpdateError }));
        skipped += 1;
        continue;
      }
      let failureReason: string | null = null;
      try {
        processedEmails.add(emailSnapshot);
        const locale = notificationLocale(campaignCustomer.preferred_locale, null);
        const localized = resolveMarketingContent(validateContent(content, locale), locale);
        const email = buildMarketingCampaignEmail(localized, locale);
        const result = await sendMarketingEmail({ customer: campaignCustomer, subject: localized.subject, html: email.html, text: email.text });
        status = result.sent ? "sent" : "skipped";
        result.sent ? sent += 1 : skipped += 1;
      } catch (emailError) { status = "failed"; failed += 1; lastFailure = emailError; failureReason = marketingDeliveryMessage(emailError, "en", "delivery"); console.error("Marketing recipient email failed", safeLogDetails({ campaignId: campaign.id, error: emailError })); }
      const { error: recipientUpdateError } = await supabase.from("marketing_campaign_recipients").update({
        status,
        sent_at: status === "sent" ? new Date().toISOString() : null,
        failure_reason: failureReason,
      }).eq("id", row.id);
      if (recipientUpdateError) console.error("Unable to persist marketing delivery status", safeLogDetails({ recipientId: row.id, status, error: recipientUpdateError }));
    }
    if (trackedRecipients === 0) throw new Error("No campaign recipients could be tracked or processed.");
    const { error: completionError } = await supabase.from("marketing_campaigns").update({ status: failed > 0 ? "failed" : "sent", sent_at: sent > 0 ? new Date().toISOString() : null }).eq("id", campaign.id);
    if (completionError) throw completionError;
    revalidatePath("/admin/marketing");
    const interfaceLocale = await getLocale();
    const summary = textFor(interfaceLocale, `Campaign complete: ${sent} sent, ${failed} failed, ${skipped} skipped.`);
    return { success: failed === 0, message: failed > 0 ? `${summary} ${marketingDeliveryMessage(lastFailure, interfaceLocale, lastFailure ? "delivery" : "campaign")}` : summary, campaignId: campaign.id };
  } catch (error) {
    console.error("Marketing campaign failed", safeLogDetails(error));
    if (activeCampaignId) {
      try {
        const { supabase } = await requireAdminUser();
        await supabase.from("marketing_campaigns").update({ status: "failed" }).eq("id", activeCampaignId);
      } catch (statusError) {
        console.error("Unable to mark marketing campaign failed", safeLogDetails(statusError));
      }
    }
    return { success: false, message: marketingDeliveryMessage(error, await getLocale(), "campaign"), ...(activeCampaignId ? { campaignId: activeCampaignId } : {}) };
  }
}

export async function loadMarketingCampaign(campaignId: string, page = 1, pageSize = 20) { return getMarketingCampaignDetail(campaignId, { page, pageSize }); }
