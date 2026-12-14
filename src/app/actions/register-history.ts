"use server";
import { getRegisterActivityPage } from "@/lib/register/pagination";
export async function loadRegisterActivity(sessionId:string,page=1,pageSize=20){return getRegisterActivityPage(sessionId,page,pageSize);}
