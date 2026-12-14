import { handleTwilioFinance } from '@/lib/twilio-finance/http';
export const runtime='nodejs';
export const maxDuration=60;
export const GET=handleTwilioFinance;
export const POST=handleTwilioFinance;
