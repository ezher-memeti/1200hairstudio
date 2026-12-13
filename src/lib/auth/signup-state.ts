import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
export type SignupState = { required: boolean; phone?: string; locale?: "en"|"de"; returnPath?: string; initialClaimed?: boolean };
export async function signupState(userId: string): Promise<SignupState> {
  const {data,error}=await createAdminClient().rpc("signup_state",{p_user:userId});
  if(error||typeof data?.required!=="boolean")throw new Error("Signup verification unavailable");
  return data;
}
export function signupReturnPath(value: unknown) { return typeof value==="string" && /^\/(?:en\/|de\/)?book$/.test(value) ? "/book" : "/account"; }
