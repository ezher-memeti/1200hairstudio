import { handleCalendar } from '@/lib/google-calendar/api';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export function PATCH(request:Request){return handleCalendar(request,'settings');}
