export const smsKinds=["confirmation","reminder","rescheduled","cancelled","thank_you"] as const;
export type SmsKind=typeof smsKinds[number];
export type SmsMode="mock"|"test"|"live";
export const uuidPattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
