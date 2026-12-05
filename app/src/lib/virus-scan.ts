import { connect } from "node:net";
import { appendAudit } from "./audit";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { auditCtx } from "./request-context";
import type { RequestCtx } from "./request-context";
import { FileError } from "./file-check";
import { parseEnv } from "./env";

/**
 * Virus scanning (plan sections 11 and S5 #23). A file is scanned before it is kept. If the scanner cannot be
 * reached the file is accepted into QUARANTINE: nobody can open it until a later scan passes.
 */
export type ScanResult = { status: "clean" } | { status: "infected"; signature: string } | { status: "unavailable"; reason: string };
/**
 * Combines several rescans into one job result. Every rescan has already run; if one of them threw, or a result could
 * not be written down, this throws so the job shows as failed and someone notices.
 */
export function summarizeRescans(results: PromiseSettledResult<RescanCount>[]): Omit<RescanCount, "failed"> {
  const rejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (rejected) throw rejected.reason;
  const counts = results.map((r) => (r as PromiseFulfilledResult<RescanCount>).value);
  const sum = (key: keyof RescanCount) => counts.reduce((total, c) => total + c[key], 0);
  if (sum("failed") > 0) throw new Error(`${sum("failed")} scan results could not be recorded; they will be tried again`);
  return { clean: sum("clean"), infected: sum("infected"), stillPending: sum("stillPending") };
}

/** Writes down that an infected file was refused, by its fingerprint only (nothing of the file is kept). */
export async function recordInfectedRefusal(
  db: Db, p: { source: "document" | "fallback"; sha256: string; actorPersonId?: string; subjectPersonId?: string; ctx?: RequestCtx }, keys?: Keys,
): Promise<void> {
  await appendAudit(db, { action: `${p.source}.refused_infected`, entityType: `${p.source}_upload`, entityId: p.sha256, ...(p.actorPersonId ? { actorPersonId: p.actorPersonId } : {}), ...(p.subjectPersonId ? { subjectPersonId: p.subjectPersonId } : {}), ...auditCtx(p.ctx ?? {}) }, keys);
}

/** What a person is told when a file is refused or rejected because of a virus. */
export const BLOCKED_MESSAGE = "The file was blocked by the virus check. Please send a clean copy.";

export interface Scanner { scan(bytes: Buffer): Promise<ScanResult> }

/** ClamAV over its network port (clamd, INSTREAM). Any failure, timeout or odd answer counts as "unavailable", never as clean. */
export class ClamdScanner implements Scanner {
  constructor(private host: string, private port: number, private timeoutMs = 60_000, private chunk = 64 * 1024) {}
  scan(bytes: Buffer): Promise<ScanResult> {
    return new Promise((resolve) => {
      let reply = "", done = false;
      const finish = (r: ScanResult) => { if (!done) { done = true; socket.destroy(); resolve(r); } };
      const socket = connect({ host: this.host, port: this.port });
      socket.setTimeout(this.timeoutMs, () => finish({ status: "unavailable", reason: "timeout" }));
      socket.on("error", (e) => finish({ status: "unavailable", reason: e.message }));
      socket.on("close", () => finish({ status: "unavailable", reason: "connection closed" }));
      socket.on("data", (d) => {
        reply += d.toString("latin1");
        if (!reply.includes("\0") && !reply.includes("\n")) return;
        const text = reply.replace(/[\0\n]+$/, "").trim();
        if (/^stream: OK$/.test(text)) return finish({ status: "clean" });
        const found = /^stream: (.+) FOUND$/.exec(text);
        if (found) return finish({ status: "infected", signature: found[1]! });
        finish({ status: "unavailable", reason: text.slice(0, 120) });
      });
      socket.on("connect", () => {
        socket.write("zINSTREAM\0");
        for (let i = 0; i < bytes.length; i += this.chunk) {
          const part = bytes.subarray(i, i + this.chunk);
          const len = Buffer.alloc(4); len.writeUInt32BE(part.length);
          socket.write(len); socket.write(part);
        }
        socket.write(Buffer.alloc(4)); // a zero-length chunk ends the stream
      });
    });
  }
}

/** The standard anti-virus test string. Every real scanner flags it, and it is harmless. */
export const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

/** For development and tests: flags the EICAR test string, and can be switched to "down". */
export class FakeScanner implements Scanner {
  down = false;
  scanned = 0;
  async scan(bytes: Buffer): Promise<ScanResult> {
    if (this.down) return { status: "unavailable", reason: "fake scanner is down" };
    this.scanned++;
    return bytes.includes(EICAR) ? { status: "infected", signature: "Eicar-Test-Signature" } : { status: "clean" };
  }
}

let shared: Scanner | undefined;
/** The scanner the environment asks for: ClamAV (CLAMD_HOST, CLAMD_PORT) or the fake one. */
export function getScanner(): Scanner {
  if (shared) return shared;
  const env = parseEnv();
  shared = env.SCAN_PROVIDER === "clamd" ? new ClamdScanner(env.CLAMD_HOST, env.CLAMD_PORT) : new FakeScanner();
  return shared;
}

/**
 * Decides what happens to a file about to be stored: "clean" (scan passed) or "pending" (scanner down, kept in
 * quarantine and scanned again later). An infected file throws and must not be kept.
 */
export async function screenFile(scanner: Scanner, bytes: Buffer): Promise<"clean" | "pending"> {
  const r = await scanner.scan(bytes);
  if (r.status === "infected") throw new FileError("infected", BLOCKED_MESSAGE);
  return r.status === "clean" ? "clean" : "pending";
}

export interface RescanCount { clean: number; infected: number; stillPending: number; /** results that could not be written down: the file stays in quarantine and the next run tries again */ failed: number }

/**
 * Scans files that were accepted while the scanner was down. `read` gets a file's bytes (it may throw, for example
 * when the owner was erased: that file stays as it is), `apply` records the result. Stops at the first "unavailable":
 * that file and all after it wait, so a scanner that is still down is not hammered.
 */
export async function rescanEach<Row>(
  rows: Row[], scanner: Scanner, read: (row: Row) => Promise<Buffer>, apply: (row: Row, result: "clean" | "infected") => Promise<void>,
): Promise<RescanCount> {
  const out: RescanCount = { clean: 0, infected: 0, stillPending: 0, failed: 0 };
  for (const [index, row] of rows.entries()) {
    let bytes: Buffer;
    try { bytes = await read(row); } catch { out.stillPending++; continue; }
    const res = await scanner.scan(bytes);
    if (res.status === "unavailable") { out.stillPending += rows.length - index; break; }
    try { await apply(row, res.status); } catch { out.failed++; continue; } // one bad row must not stop the others
    out[res.status]++;
  }
  return out;
}
