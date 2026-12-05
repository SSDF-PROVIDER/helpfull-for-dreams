/** Who and what a request came from, recorded in the audit log. One definition for every module. */
export interface RequestCtx { ip?: string | null; device?: string | null; requestId?: string | null }

export const auditCtx = (c: RequestCtx) => ({ ip: c.ip ?? null, device: c.device ?? null, requestId: c.requestId ?? null });
