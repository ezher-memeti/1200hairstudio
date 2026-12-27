/** The studio earns the service charge on completion. Prices on reservations remain forecasts. */
export function outstandingBalance(item: { appointmentStatus: string; amountDue: number; netPaid: number }) {
  return item.appointmentStatus === "completed"
    ? Math.max(0, Math.round((item.amountDue - item.netPaid) * 100) / 100)
    : 0;
}
