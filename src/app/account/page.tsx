import { parsePage, type PageSearchParams } from "@/lib/pagination";
import type { Viewport } from "next";
import mobileNavigation from "@/components/account/CustomerMobileNavigation.module.css";
import Header from "@/components/layout/Header";
import Footer from "@/components/layout/Footer";
import CustomerAccountView from "@/components/account/CustomerAccountView";
import { getCustomerAppointmentPage, getCustomerOverviewAppointments } from "@/lib/appointments/queries";
import { ensureCustomerRecord } from "@/lib/auth/customer";
import { getActiveServices } from "@/lib/public/services";
import { getCustomerBookingDates } from "@/lib/booking/horizon";
import { getLocale } from "next-intl/server";
import { getBookingSettings } from "@/lib/booking/settings";
import { getCustomerManagementCapabilities } from "@/lib/booking/policy";
import { getCustomerReceiptPage, getCustomerReceiptsForAppointments } from "@/lib/receipts/server";
import { getMyLoyaltySummary } from "@/lib/loyalty/customer-summary";
import { getRecurringBookingPage } from "@/lib/recurring-bookings/service";

export const viewport: Viewport = { viewportFit: "cover" };

export default async function AccountPage({ searchParams }: { searchParams?: Promise<PageSearchParams> }) {
  const query = await searchParams ?? {};
  const request = parsePage(query);
  const selectedTab = typeof query.tab === "string" && ["overview", "appointments", "loyalty", "receipts", "account"].includes(query.tab) ? query.tab as "overview" | "appointments" | "loyalty" | "receipts" | "account" : "overview";
  const filter = query.appointmentFilter === "past" || query.appointmentFilter === "cancelled" ? query.appointmentFilter : "upcoming";
  const initialTab = query?.section === "calendar" || ["connected","authorization","invalid_state","wrong_account","missing_refresh_token","stale_connection","disabled","forbidden","unauthenticated","provisioning_unknown","calendar_missing","ownership_conflict","unavailable"].includes(typeof query.calendar === "string" ? query.calendar : "") ? "account" : selectedTab;
  const customer = await ensureCustomerRecord();
  const [services, bookingSettings, loyalty, recurringCurrent, recurringHistory] = await Promise.all([
    getActiveServices(),
    getBookingSettings(),
    getMyLoyaltySummary(customer.id, { visits: parsePage(query,"lv_"), rewards: parsePage(query,"lr_"), history: initialTab === "loyalty" }),
    getRecurringBookingPage(customer.id, parsePage(query, "rc_"), false),
    getRecurringBookingPage(customer.id, parsePage(query, "rh_"), true),
  ]);
  const now = new Date().toISOString();
  const [overview, appointmentPage, receiptPage] = await Promise.all([
    getCustomerOverviewAppointments(customer.id, services, now),
    initialTab === "appointments" ? getCustomerAppointmentPage(customer.id, services, request, filter, now) : Promise.resolve(null),
    initialTab === "receipts" ? getCustomerReceiptPage(customer.id, request) : Promise.resolve(null),
  ]);
  const upcomingAppointments = overview.upcoming;
  const pastAppointments = overview.past;
  const appointmentReceipts = await getCustomerReceiptsForAppointments(customer.id, [...new Set([...upcomingAppointments, ...pastAppointments, ...appointmentPage?.items ?? []].map(item => item.id))]);
  const receipts = receiptPage?.items ?? appointmentReceipts;
  const bookingDates = getCustomerBookingDates(bookingSettings, new Date(), await getLocale())
    .map(({ id, day, date, month }) => ({ id, day, date, month }));
  const bookingCapabilities = Object.fromEntries(
    [...upcomingAppointments, ...appointmentPage?.items ?? []].map((appointment) => [appointment.id, getCustomerManagementCapabilities(appointment, bookingSettings)]),
  );

  return (
    <div className={mobileNavigation.page}>
      <Header />
      <main className="bg-background">
        <section className="page-container py-12 sm:py-16 lg:py-20">
          <CustomerAccountView initialTab={initialTab} appointmentPage={appointmentPage} receiptPage={receiptPage} initialAppointmentFilter={filter} recentCompleted={overview.completed}
            customer={{
              id: customer.id,
              full_name: customer.full_name,
              email: customer.email,
              phone: customer.phone,
              marketing_email_consent: customer.marketing_email_consent,
              marketing_email_consented_at: customer.marketing_email_consented_at,
              marketing_email_consent_source: customer.marketing_email_consent_source,
              marketing_email_unsubscribed_at: customer.marketing_email_unsubscribed_at,
            }}
            upcomingAppointments={upcomingAppointments}
            pastAppointments={pastAppointments}
            bookingDates={bookingDates}
            bookingCapabilities={bookingCapabilities}
            receipts={receipts}
            loyalty={loyalty}
            services={services.map((service) => ({ id: service.id, name: service.name }))}
            recurringBookings={[...recurringCurrent.items, ...recurringHistory.items]} recurringPages={{ current: recurringCurrent, history: recurringHistory }}
          />
        </section>
      </main>
      <Footer />
    </div>
  );
}
