import { createServerClient } from "@supabase/ssr";
import {
  type NextRequest,
  NextResponse,
} from "next/server";
import { isLocale, localeCookie } from "@/i18n/config";
import { isStaleRefreshTokenError } from "@/lib/supabase/auth-errors";

function elapsedMilliseconds(startedAt: number) {
  return performance.now() - startedAt;
}

function formatDuration(duration: number) {
  return duration.toFixed(2);
}

function clearSupabaseAuthCookies(
  request: NextRequest,
  response: NextResponse,
) {
  const cookieNames = request.cookies
    .getAll()
    .map((cookie) => cookie.name)
    .filter(
      (name) =>
        (name.startsWith("sb-") || name.includes("supabase-auth-token")) &&
        !name.includes("-code-verifier"),
    );

  cookieNames.forEach((name) => {
    request.cookies.delete(name);
    response.cookies.set(name, "", {
      maxAge: 0,
      expires: new Date(0),
      path: "/",
    });
  });
}

export async function updateSession(request: NextRequest, initialResponse?: NextResponse) {
  const middlewareStartedAt = performance.now();
  const pathname = request.nextUrl.pathname;
  let cookieReadDuration = 0;
  let cookieWriteDuration = 0;

  let response = initialResponse ?? NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  const clientCreationStartedAt = performance.now();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          const startedAt = performance.now();
          const cookies = request.cookies.getAll();
          const duration = elapsedMilliseconds(startedAt);
          cookieReadDuration += duration;
          return cookies;
        },
        setAll(cookiesToSet) {
          // Pending PKCE signup/other authorizations are independent of an old
          // login session. OTP recovery does not create or use these cookies.
          cookiesToSet = cookiesToSet.filter(({ name, options }) =>
            !(name.includes("-code-verifier") && options.maxAge === 0),
          );
          const startedAt = performance.now();
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          // Forward refreshed cookies into the rewritten server render as well as
          // the browser response. Preserve locale headers and accumulated cookies.
          const previous = response;
          const rewrite = previous.headers.get("x-middleware-rewrite");
          response = rewrite
            ? NextResponse.rewrite(rewrite, { request: { headers: request.headers } })
            : NextResponse.next({ request: { headers: request.headers } });
          previous.cookies.getAll().forEach(cookie => response.cookies.set(cookie));
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          const duration = elapsedMilliseconds(startedAt);
          cookieWriteDuration += duration;
        },
      },
    },
  );
  const clientCreationDuration = elapsedMilliseconds(clientCreationStartedAt);

  const authStartedAt = performance.now();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  const authDuration = elapsedMilliseconds(authStartedAt);

  // Only customer API access is gated; signup/phone verification, guest and admin routes stay independent.
  if(user && !error && (/^\/api\/customer(?:\/|$)/.test(pathname) || /^\/api\/account(?:\/|$)/.test(pathname) && pathname!=="/api/account/phone-verification")) {
    const {data:pending,error:pendingError}=await supabase.rpc("signup_pending_self");
    if(pendingError || typeof pending!=="boolean" || pending===true) {
      const blocked=NextResponse.json({success:false,code:pendingError||typeof pending!=="boolean"?"unavailable":"signup_required"},{status:pendingError||typeof pending!=="boolean"?503:403,headers:{"Cache-Control":"private, no-store"}});
      response.cookies.getAll().forEach(cookie=>blocked.cookies.set(cookie));
      return blocked;
    }
  }


  // Only legacy, unprefixed UI requests need account-locale negotiation.
  if (user && !error && !request.cookies.get(localeCookie) && !/^\/(?:de|en|api|auth|_next)(?:\/|$)/.test(pathname) && !/\.[^/]+$/.test(pathname)) {
    const [{ data: customer }, { data: profile }] = await Promise.all([
      supabase.from("customers").select("preferred_locale").eq("profile_id", user.id).maybeSingle(),
      supabase.from("profiles").select("preferred_locale").eq("id", user.id).maybeSingle(),
    ]);
    const preferred = isLocale(customer?.preferred_locale) ? customer.preferred_locale : profile?.preferred_locale;
    if (isLocale(preferred)) response.headers.set("x-app-preferred-locale", preferred);
  }

  let staleCookieClearDuration = 0;
  if (isStaleRefreshTokenError(error)) {
    const staleCookieClearStartedAt = performance.now();
    clearSupabaseAuthCookies(request, response);
    staleCookieClearDuration = elapsedMilliseconds(staleCookieClearStartedAt);
  }

  const middlewareDuration = elapsedMilliseconds(middlewareStartedAt);

  response.headers.append(
    "Server-Timing",
    [
      `middleware;dur=${formatDuration(middlewareDuration)}`,
      `supabase-client;dur=${formatDuration(clientCreationDuration)}`,
      `supabase-auth;dur=${formatDuration(authDuration)}`,
      `cookie-read;dur=${formatDuration(cookieReadDuration)}`,
      `cookie-write;dur=${formatDuration(cookieWriteDuration)}`,
      `stale-cookie-clear;dur=${formatDuration(staleCookieClearDuration)}`,
    ].join(", "),
  );

  return response;
}
