import { authorize } from "./permissions";
import type { Action, Decision, Role } from "./permissions";

export interface Principal {
  personId: string;
  roles: Role[];
}

type Resolver = (req: Request) => Promise<Principal | null>;

// Sessions arrive with staff and student authentication (issues #19 and #20).
// Until then nobody is signed in, so every protected route answers 401.
let resolver: Resolver = async () => null;
export function setPrincipalResolver(r: Resolver): void {
  resolver = r;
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
) {
  return async (req: Request, routeCtx: Ctx): Promise<Response> => {
    const principal = await resolver(req);
    if (!principal) return Response.json({ error: "unauthenticated" }, { status: 401 });
    const decision = authorize(principal.roles, action);
    if (!decision.allowed) return Response.json({ error: "forbidden" }, { status: 403 });
    return handler(req, { principal, decision }, routeCtx);
  };
}
