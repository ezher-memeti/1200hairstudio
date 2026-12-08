import SmsPreferenceControl from "@/components/sms/SmsPreferenceControl";
import { getLocale } from "next-intl/server";

import { getTranslations } from "next-intl/server";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import BookingManagementView from "@/components/booking/BookingManagementView";
import { formatZurichDate, formatZurichTimeRange } from "@/lib/appointments/availability";
import { resolveManagedAppointment } from "@/lib/appointments/management";
import { generateUpcomingDateOptions, getCurrentZurichDateTime } from "@/lib/public/booking-availability";
import { getBookingSettings } from "@/lib/booking/settings";
import { getCustomerManagementCapabilities } from "@/lib/booking/policy";

const INVALID_LINK_MESSAGE = "This booking could not be found or this management link is no longer valid.";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Manage Booking | 1200 Hairstudio",
  robots: { index: false, follow: false },
};

export default async function ManageBookingPage({ params }: { params: Promise<{ token: string }> }) {
  const ui = await getTranslations("ui");

  const { token } = await params;
  const managed = await resolveManagedAppointment(token);

  if (!managed) {
    return <><Header /><main className="page-container flex min-h-[65vh] items-center justify-center py-16"><div className="max-w-xl border border-border bg-surface p-8 text-center sm:p-12"><p className="font-primary text-[10px] uppercase tracking-[0.3em] text-accent">{ui("mef0f85c8ba0a")}</p><h1 className="mt-5 font-display text-4xl uppercase leading-none text-foreground">{ui("mb1e6a1dcebcd")}</h1><p className="mt-5 font-primary text-sm leading-7 text-foreground-secondary">{INVALID_LINK_MESSAGE}</p></div></main><Footer /></>;
  }

  const { appointment, supabase } = managed;
  const { data: service } = await supabase.from("services").select("name").eq("id", appointment.service_id).maybeSingle();
  const bookingSettings = await getBookingSettings();
  const capabilities = getCustomerManagementCapabilities(appointment, bookingSettings);
  const dates = generateUpcomingDateOptions(getCurrentZurichDateTime().dateKey, { count: 14, horizonDays: bookingSettings.maximumHorizonDays + 1 }).map(({ id, day, date, month }) => ({ id, day, date, month }));

  return (
    <>
      <Header />
      <main className="page-container min-h-[70vh] py-10 sm:py-16 lg:py-20">
        <SmsPreferenceControl token={token} />
        <BookingManagementView
          token={token}
          booking={{
            reference: appointment.booking_reference ?? "Booking",
            service: service?.name ?? "Service",
            date: formatZurichDate(appointment.start_at, await getLocale()),
            time: formatZurichTimeRange(appointment.start_at, appointment.end_at),
            status: appointment.status.replace("_", " "),
            ...capabilities,
          }}
          dates={dates}
        />
      </main>
      <Footer />
    </>
  );
}
