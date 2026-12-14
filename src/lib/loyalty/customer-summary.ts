import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { PageRequest } from "@/lib/pagination";

import { requireCustomerUser } from "@/lib/auth/customer";
import type { LoyaltyRewardType } from "@/lib/loyalty/settings";

export type CustomerLoyaltyVisit = {
  id: string;
  appointmentId: string;
  appointmentStartAt: string | null;
  serviceName: string | null;
  isEligible: boolean;
  rewardCycle: number;
  createdAt: string;
};

export type CustomerLoyaltyReward = {
  id: string;
  rewardType: LoyaltyRewardType;
  rewardValue: number | null;
  status: "available" | "reserved" | "redeemed" | "expired" | "cancelled" | string;
  earnedAt: string;
  expiresAt: string | null;
  redeemedAt: string | null;
  redeemedAppointmentId: string | null;
};

export type CustomerLoyaltySummary = {
  visitPage?: PageRequest & { total: number };
  rewardPage?: PageRequest & { total: number };
  eligibleVisitsTotal?: number;
  availableReward?: CustomerLoyaltyReward | null;
  isEnabled: boolean;
  visitsRequired: number;
  configuredRewardType: LoyaltyRewardType;
  configuredRewardValue: number | null;
  rewardExpiryDays: number | null;
  rewardVisitCountsTowardNext: boolean;
  eligibleVisitsInCurrentCycle: number;
  visitsRemaining: number;
  progressPercent: number;
  availableRewards: number;
  earnedRewards: number;
  redeemedRewards: number;
  visits: CustomerLoyaltyVisit[];
  rewards: CustomerLoyaltyReward[];
};

const finiteNumber = (value: unknown, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export function calculateCustomerLoyaltySummary(input: {
  isEnabled: boolean;
  visitsRequired: number;
  configuredRewardType: LoyaltyRewardType;
  configuredRewardValue: number | null;
  rewardExpiryDays: number | null;
  rewardVisitCountsTowardNext: boolean;
  visits: CustomerLoyaltyVisit[];
  rewards: CustomerLoyaltyReward[];
}): CustomerLoyaltySummary {
  const visitsRequired = Math.max(1, Math.floor(input.visitsRequired));
  const currentCycle = Math.max(1, ...input.visits.map((visit) => visit.rewardCycle));
  const eligibleVisits = input.visits.filter((visit) => visit.rewardCycle === currentCycle && visit.isEligible).length;
  const completed = Math.min(eligibleVisits, visitsRequired);

  return {
    ...input,
    visitsRequired,
    eligibleVisitsInCurrentCycle: completed,
    visitsRemaining: Math.max(0, visitsRequired - completed),
    progressPercent: Math.min(100, (completed / visitsRequired) * 100),
    availableRewards: input.rewards.filter((reward) => reward.status === "available").length,
    earnedRewards: input.rewards.length,
    redeemedRewards: input.rewards.filter((reward) => reward.status === "redeemed").length,
    visits: input.visits.slice().sort((first, second) => new Date(second.appointmentStartAt ?? second.createdAt).getTime() - new Date(first.appointmentStartAt ?? first.createdAt).getTime()),
    rewards: input.rewards.slice().sort((first, second) => new Date(second.earnedAt).getTime() - new Date(first.earnedAt).getTime()),
  };
}

export async function getMyLoyaltySummary(customerId: string, options?: { visits: PageRequest; rewards: PageRequest; history: boolean }): Promise<CustomerLoyaltySummary> {
  const { supabase } = await requireCustomerUser();
  const response = await supabase.rpc("get_my_customer");
  const customer = Array.isArray(response.data) ? response.data[0] : response.data;
  if (response.error || !customer || customer.id !== customerId) throw new Error("Customer account not found.");
  const { data, error } = await createAdminClient().rpc("dashboard_loyalty", { p_customer: customerId, p_visits_page: options?.visits.page ?? 1, p_visits_size: options?.visits.pageSize ?? 20, p_rewards_page: options?.rewards.page ?? 1, p_rewards_size: options?.rewards.pageSize ?? 20, p_history: options?.history ?? true });
  if (error || !data) throw new Error("Unable to load loyalty details.");
  return data as CustomerLoyaltySummary;
}
