import type { BookingSettings } from "@/lib/admin/settings";
import { addDaysToDateKey, generateUpcomingDateOptions, getCurrentZurichDateTime } from "@/lib/public/booking-availability-utils";

/** Inclusive calendar-day boundary in studio time, independent of DST or browser time. */
export function getLastCustomerBookingDate(settings: BookingSettings, now = new Date()) {
  return addDaysToDateKey(getCurrentZurichDateTime(now).dateKey, settings.maximumHorizonDays);
}

export function getCustomerBookingDates(settings: BookingSettings, now = new Date(), locale?: string) {
  const days = settings.maximumHorizonDays + 1; // Today through today + horizon, inclusive.
  return generateUpcomingDateOptions(getCurrentZurichDateTime(now).dateKey, {
    count: days,
    horizonDays: days,
    locale,
  });
}
