import { handleCalendar } from '@/lib/google-calendar/api';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function GET(request:Request){return handleCalendar(request,'status');}
