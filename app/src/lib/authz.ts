import { AUTH } from "./auth-config";
import { hasAcceptedConfidentiality } from "./confidentiality";
import { getPool } from "./db";
import { readCookie, sameOrigin } from "./http";
import { authorize, reliesOnApproverRole } from "./permissions";
import type { Action, Decision, Role } from "./permissions";
import { resolveSession, stepUpValid } from "./sessions";

export interface Principal {
  personId: string;
  roles: Role[];
  sessionId?: string;
  /** When the person last proved their authenticator code (step-up). */
  stepUpAt?: Date | null;
}

/** A browser sending a change from another website is refused, on top of the SameSite cookie. Reading is allowed. */
const crossSiteWrite = (req: Request): boolean => req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req, process.env.PUBLIC_BASE_URL ?? req.url);
const FORBIDDEN = () => Response.json({ error: "forbidden" }, { status: 403 });

type Resolver = (req: Request) => Promise<Principal | null>;

/** Reads the session cookie. No cookie means nobody is signed in. */
const sessionResolver: Resolver = async (req) => {
  const token = readCookie(req, AUTH.cookieName);
  if (!token) return null;
  const s = await resolveSession(getPool(), token);
  return s ? { personId: s.personId, roles: s.roles, sessionId: s.sessionId, stepUpAt: s.stepUpAt } : null;
};

let resolver: Resolver = sessionResolver;
export function setPrincipalResolver(r: Resolver | null): void {
  resolver = r ?? sessionResolver;
}

/** Whether an approver has accepted the confidentiality agreement in force. Replaceable in tests, like the principal resolver. */
type AgreementCheck = (personId: string) => Promise<boolean>;
const databaseCheck: AgreementCheck = (personId) => hasAcceptedConfidentiality(getPool(), personId);
let agreementCheck: AgreementCheck = databaseCheck;
export function setAgreementCheck(c: AgreementCheck | null): void {
  agreementCheck = c ?? databaseCheck;
}

export interface AuthorizedContext {
  principal: Principal;
  decision: Extract<Decision, { allowed: true }>;
}

/**
 * Wrap every API route handler in this. 401 when nobody is signed in, 403 when
 * the role is not allowed. A test fails if an API route skips it (see
 * src/lib/__tests__/routes-guarded.test.ts).
 */
export function withPermission<Ctx = unknown>(
  action: Action,
  handler: (req: Request, ctx: AuthorizedContext, routeCtx: Ctx) => Response | Promise<Response>,
  opts: { stepUp?: boolean } = {},
) {
  return async (req: Request, routeCtx: Ctx): Promise<Response> => {
    if (crossSiteWrite(req)) return FORBIDDEN();
    const principal = await resolver(req);
    if (!principal) return Response.json({ error: "unauthenticated" }, { status: 401 });
    const decision = authorize(principal.roles, action);
    if (!decision.allowed) return FORBIDDEN();
    // An approver opens nothing until they have accepted the confidentiality agreement (issue #47).
    if (reliesOnApproverRole(principal.roles, action) && !(await agreementCheck(principal.personId))) {
      return Response.json({ error: "agreement_required", message: "Please accept the confidentiality agreement first" }, { status: 403 });
    }
    // Approving, recording money and changing records need a fresh authenticator check (10 minutes).
    if (opts.stepUp && !stepUpValid(principal.stepUpAt ?? null)) {
      return Response.json({ error: "step_up_required" }, { status: 403 });
    }
    return handler(req, { principal, decision }, routeCtx);
  };
}

/** For routes any signed-in person may call (sign out, who am I, step-up). */
export function withSession<Ctx = unknown>(
  handler: (req: Request, principal: Principal, routeCtx: Ctx) => Response | Promise<Response>,
) {
  return async (req: Request, routeCtx: Ctx): Promise<Response> => {
    if (crossSiteWrite(req)) return FORBIDDEN();
    const principal = await resolver(req);
    if (!principal) return Response.json({ error: "unauthenticated" }, { status: 401 });
    return handler(req, principal, routeCtx);
  };
}
