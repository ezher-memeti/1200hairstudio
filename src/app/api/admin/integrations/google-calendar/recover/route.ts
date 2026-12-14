import { handleCalendar } from '@/lib/google-calendar/api';
export const runtime='nodejs';
export const maxDuration=60;
export const dynamic='force-dynamic';
export function POST(request:Request){return handleCalendar(request,'recover');}
