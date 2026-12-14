import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { CodeChallengeMethod } from "google-auth-library";
import { json, sameOrigin, requestOrigin } from "@/lib/google-calendar/http";
import { customerCalendarOwner, customerSessionHash } from "./auth";
import {
  CUSTOMER_CALENDAR_SCOPES,
  customerCalendarReturn,
  hash,
  type CustomerCalendarConfig,
} from "./config";
import {
  encryptCustomerSecret,
  decryptCustomerSecret,
  secretContext,
} from "./crypto";
import {
  ccRpc,
  customerIntegration,
  customerCredential,
  type CustomerCalendarDB,
} from "./store";
import {
  CustomerCalendarProvider,
  customerOAuthClient,
  CalendarFailure,
} from "./provider";
import type { CustomerIntegration } from "./types";
const COOKIE = "1200_customer_calendar_oauth",
  PATH = "/api/customer/integrations/google-calendar/callback";
export async function provisionCustomerCalendar(
  db: CustomerCalendarDB,
  config: CustomerCalendarConfig,
  integration: CustomerIntegration,
  user: string,
  provider: CustomerCalendarProvider,
  recoveryId?: string,
) {
  const args = {
    p_id: integration.id,
    p_user: user,
    p_environment: config.environment,
    p_epoch: integration.epoch,
  };
  let id = recoveryId || integration.google_calendar_id;
  if (id) {
    if (id.length > 256 || !id.endsWith("@group.calendar.google.com"))
      throw new Error("invalid_request");
    await provider.validateCalendar(id, integration);
  } else {
    if (!(await ccRpc<boolean>(db, "cc_provision_claim", args)))
      throw new CalendarFailure("provisioning_unknown");
    try {
      id = await provider.createCalendar(integration);
    } catch {
      throw new CalendarFailure("provisioning_unknown");
    }
  }
  if (
    !(await ccRpc<boolean>(db, "cc_set_calendar", {
      ...args,
      p_calendar: id,
      p_test_ids: config.testIds,
    }))
  )
    throw new CalendarFailure("provisioning_unknown");
}
export async function customerCalendarConnect(request: Request) {
  try {
    const { user, customer, db, config } = await customerCalendarOwner();
    sameOrigin(request, true);
    if (requestOrigin(request) !== config.origin)
      throw new Error("configuration");
    const url = new URL(request.url);
    if ([...url.searchParams.keys()].some((k) => k !== "locale"))
      throw new Error("invalid_request");
    const locale = url.searchParams.get("locale") === "en" ? "en" : "de";
    const client = customerOAuthClient(config),
      verifier = await client.generateCodeVerifierAsync(),
      state = randomBytes(32).toString("base64url"),
      nonce = hash(state);
    if (!verifier.codeChallenge) throw new Error("configuration");
    await ccRpc(db, "cc_begin_oauth", {
      p_environment: config.environment,
      p_user: user.id,
      p_session: await customerSessionHash(user.id),
      p_hash: hash(state),
      p_verifier: encryptCustomerSecret(
        verifier.codeVerifier,
        secretContext("state", config.environment, customer.id, hash(state)),
      ),
      p_nonce: nonce,
      p_return: `/${locale}/account`,
    });
    const response = NextResponse.redirect(
      client.generateAuthUrl({
        scope: [...CUSTOMER_CALENDAR_SCOPES],
        access_type: "offline",
        prompt: "consent select_account",
        include_granted_scopes: false,
        state,
        nonce,
        code_challenge: verifier.codeChallenge,
        code_challenge_method: CodeChallengeMethod.S256,
      }),
    );
    response.cookies.set(COOKIE, state, {
      httpOnly: true,
      secure: config.origin.startsWith("https:"),
      sameSite: "lax",
      path: PATH,
      maxAge: 600,
    });
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch (error) {
    const code =
      error instanceof Error &&
      [
        "unauthenticated",
        "forbidden",
        "disabled",
        "rate_limited",
        "draining",
        "configuration",
      ].includes(error.message)
        ? error.message
        : "unavailable";
    return json(
      { success: false, code },
      code === "unauthenticated"
        ? 401
        : code === "forbidden"
          ? 403
          : code === "rate_limited"
            ? 429
            : 409,
    );
  }
}
export async function customerCalendarCallback(request: Request) {
  let config: CustomerCalendarConfig | undefined,
    destination = "/de/account",
    context: Awaited<ReturnType<typeof customerCalendarOwner>> | undefined,
    epoch: number | undefined,
    integrationId: string | undefined;
  const back = (code: string) => {
    if (!config) return json({ success: false, code: "disabled" }, 503);
    const r = NextResponse.redirect(
      new URL(
        `${destination}?calendar=${encodeURIComponent(code)}`,
        config.origin,
      ),
    );
    r.cookies.set(COOKIE, "", {
      httpOnly: true,
      secure: config.origin.startsWith("https:"),
      sameSite: "lax",
      path: PATH,
      maxAge: 0,
    });
    r.headers.set("Cache-Control", "private, no-store");
    r.headers.set("Referrer-Policy", "no-referrer");
    return r;
  };
  try {
    context = await customerCalendarOwner();
    config = context.config;
    const { db, user, customer } = context,
      url = new URL(request.url),
      state = url.searchParams.get("state"),
      cookie = (await cookies()).get(COOKIE)?.value;
    if (
      !state ||
      !cookie ||
      !/^[A-Za-z0-9_-]{43}$/.test(state) ||
      state.length !== cookie.length ||
      !timingSafeEqual(Buffer.from(state), Buffer.from(cookie))
    )
      throw new Error("invalid_state");
    const s = await ccRpc<{
      integration_id: string;
      customer_id: string;
      epoch: number;
      encrypted_verifier: string;
      nonce_hash: string;
      return_path: string;
    } | null>(db, "cc_consume_oauth", {
      p_hash: hash(state),
      p_user: user.id,
      p_session: await customerSessionHash(user.id),
      p_environment: config.environment,
    });
    if (
      !s ||
      s.customer_id !== customer.id ||
      !customerCalendarReturn(s.return_path)
    )
      throw new Error("invalid_state");
    destination = s.return_path;
    epoch = s.epoch;
    integrationId = s.integration_id;
    if (url.searchParams.has("error")) throw new Error("authorization");
    const code = url.searchParams.get("code");
    if (!code || code.length > 4096) throw new Error("invalid_state");
    const client = customerOAuthClient(config),
      { tokens } = await client.getToken({
        code,
        codeVerifier: decryptCustomerSecret(
          s.encrypted_verifier,
          secretContext("state", config.environment, customer.id, hash(state)),
        ),
        redirect_uri: config.redirect,
      });
    if (
      !tokens.id_token ||
      !tokens.scope?.split(" ").includes(CUSTOMER_CALENDAR_SCOPES[1])
    )
      throw new Error("authorization");
    const payload = (
      await client.verifyIdToken({
        idToken: tokens.id_token,
        audience: config.clientId,
      })
    ).getPayload();
    if (
      !payload?.sub ||
      payload.nonce !== s.nonce_hash ||
      s.nonce_hash !== hash(state)
    )
      throw new Error("authorization");
    const integration = await customerIntegration(
      db,
      customer.id,
      user.id,
      config.environment,
    );
    if (
      !integration ||
      integration.id !== s.integration_id ||
      integration.epoch !== s.epoch ||
      integration.status !== "connecting"
    )
      throw new Error("stale_connection");
    if (
      integration.google_account_identifier &&
      (integration.google_account_identifier !== payload.sub ||
        integration.oauth_client_hash !== hash(config.clientId!))
    )
      throw new Error("wrong_account");
    let token = tokens.refresh_token;
    if (
      !token &&
      integration.google_account_identifier === payload.sub &&
      integration.oauth_client_hash === hash(config.clientId!)
    ) {
      const cipher = await customerCredential(db, integration.id);
      if (cipher)
        token = decryptCustomerSecret(
          cipher,
          secretContext(
            "google",
            config.environment,
            customer.id,
            integration.id,
          ),
        );
    }
    if (!token) throw new Error("missing_refresh_token");
    await ccRpc(db, "cc_save_credentials", {
      p_id: integration.id,
      p_user: user.id,
      p_environment: config.environment,
      p_epoch: integration.epoch,
      p_sub: payload.sub,
      p_email: payload.email_verified ? (payload.email ?? null) : null,
      p_client: hash(config.clientId!),
      p_token: encryptCustomerSecret(
        token,
        secretContext(
          "google",
          config.environment,
          customer.id,
          integration.id,
        ),
      ),
      p_version: config.keyVersion,
      p_scopes: tokens.scope.split(" "),
    });
    await provisionCustomerCalendar(
      db,
      config,
      integration,
      user.id,
      new CustomerCalendarProvider(config, token),
    );
    return back("connected");
  } catch (error) {
    const code =
      error instanceof Error &&
      [
        "invalid_state",
        "authorization",
        "wrong_account",
        "missing_refresh_token",
        "stale_connection",
        "disabled",
        "forbidden",
        "unauthenticated",
        "provisioning_unknown",
        "calendar_missing",
        "ownership_conflict",
      ].includes(error.message)
        ? error.message
        : "unavailable";
    if (
      context &&
      integrationId &&
      epoch !== undefined &&
      !["invalid_state", "stale_connection"].includes(code)
    ) {
      try {
        await ccRpc(context.db, "cc_problem", {
          p_id: integrationId,
          p_environment: context.config.environment,
          p_epoch: epoch,
          p_code: [
            "provisioning_unknown",
            "calendar_missing",
            "ownership_conflict",
          ].includes(code)
            ? code
            : "authorization",
          p_pause: true,
        });
      } catch {
        /* Redirect safely; no SDK payload or callback URL is logged. */
      }
    }
    return back(code);
  }
}
