import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { RescanCount } from "../virus-scan";
import { FileError } from "../file-check";
import { ClamdScanner, EICAR, FakeScanner, rescanEach, screenFile, summarizeRescans } from "../virus-scan";
import { infectedJpeg, jpeg } from "./files";

describe("the fake scanner (development and tests)", () => {
  it("passes ordinary files and flags the standard test string, wherever it is in the file", async () => {
    const s = new FakeScanner();
    expect(await s.scan(jpeg())).toEqual({ status: "clean" });
    expect(await s.scan(infectedJpeg())).toEqual({ status: "infected", signature: "Eicar-Test-Signature" });
    expect(await s.scan(Buffer.from(EICAR))).toMatchObject({ status: "infected" });
  });
  it("can be switched to down", async () => {
    const s = new FakeScanner();
    s.down = true;
    expect(await s.scan(jpeg())).toMatchObject({ status: "unavailable" });
  });
});

describe("what happens to a file after the scan", () => {
  it("clean: kept; scanner down: kept in quarantine (pending); infected: refused", async () => {
    const s = new FakeScanner();
    expect(await screenFile(s, jpeg())).toBe("clean");
    await expect(screenFile(s, infectedJpeg())).rejects.toMatchObject({ code: "infected" });
    await expect(screenFile(s, infectedJpeg())).rejects.toBeInstanceOf(FileError);
    s.down = true;
    expect(await screenFile(s, jpeg())).toBe("pending");
    expect(await screenFile(s, infectedJpeg())).toBe("pending"); // cannot know yet: it waits, and the later scan decides
  });
});

describe("scanning files that waited in quarantine", () => {
  const rows = [{ id: "a", file: jpeg() }, { id: "b", file: infectedJpeg() }, { id: "c", file: jpeg() }];
  const run = (scanner: FakeScanner, read = async (r: (typeof rows)[number]) => r.file) => {
    const applied: [string, string][] = [];
    return rescanEach(rows, scanner, read, async (r, result) => { applied.push([r.id, result]); }).then((count) => ({ count, applied }));
  };
  it("passes clean files, flags infected ones, and tells apply what happened to each", async () => {
    const { count, applied } = await run(new FakeScanner());
    expect(count).toEqual({ clean: 2, infected: 1, stillPending: 0, failed: 0 });
    expect(applied).toEqual([["a", "clean"], ["b", "infected"], ["c", "clean"]]);
  });
  it("a scanner that is down changes nothing and is asked only once", async () => {
    const down = new FakeScanner(); down.down = true;
    const { count, applied } = await run(down);
    expect(count).toEqual({ clean: 0, infected: 0, stillPending: rows.length, failed: 0 });
    expect(applied).toEqual([]);
  });
  it("a file that cannot be read stays as it is and the others carry on", async () => {
    const { count, applied } = await run(new FakeScanner(), async (r) => { if (r.id === "a") throw new Error("owner erased"); return r.file; });
    expect(count).toEqual({ clean: 1, infected: 1, stillPending: 1, failed: 0 });
    expect(applied.map(([id]) => id)).toEqual(["b", "c"]);
  });
  it("when the scanner goes down part way, the earlier results stand and the rest wait", async () => {
    const flaky = new FakeScanner();
    const original = flaky.scan.bind(flaky);
    let calls = 0;
    flaky.scan = async (b) => (++calls === 2 ? { status: "unavailable", reason: "went down" } : original(b));
    const { count, applied } = await run(flaky);
    expect(count).toEqual({ clean: 1, infected: 0, stillPending: 2, failed: 0 });
    expect(applied).toEqual([["a", "clean"]]);
  });
  it("nothing to do is fine", async () => {
    expect(await rescanEach([], new FakeScanner(), async () => Buffer.alloc(0), async () => {})).toEqual({ clean: 0, infected: 0, stillPending: 0, failed: 0 });
  });
  it("a result that cannot be written down is counted as failed and the other files carry on", async () => {
    const applied: string[] = [];
    const count = await rescanEach(rows, new FakeScanner(), async (r) => r.file, async (r) => { if (r.id === "b") throw new Error("database busy"); applied.push(r.id); });
    expect(count).toEqual({ clean: 2, infected: 0, stillPending: 0, failed: 1 });
    expect(applied).toEqual(["a", "c"]);
  });
});

describe("combining rescans into one job result", () => {
  const ok = (over: Partial<RescanCount> = {}): PromiseSettledResult<RescanCount> => ({ status: "fulfilled", value: { clean: 0, infected: 0, stillPending: 0, failed: 0, ...over } });
  it("adds the counts up", () => {
    expect(summarizeRescans([ok({ clean: 2, infected: 1 }), ok({ clean: 1, stillPending: 3 })])).toEqual({ clean: 3, infected: 1, stillPending: 3 });
  });
  it("fails the job when one rescan threw, so it is noticed", () => {
    expect(() => summarizeRescans([ok(), { status: "rejected", reason: new Error("database down") }])).toThrow("database down");
  });
  it("fails the job when a result could not be written down, saying how many", () => {
    expect(() => summarizeRescans([ok({ failed: 2 }), ok({ failed: 1 })])).toThrow("3 scan results could not be recorded");
  });
});

/**
 * ClamAV is tested against a real TCP server that speaks the clamd INSTREAM protocol: "zINSTREAM\0", then pieces
 * each with a 4-byte length in front, then a zero length. This checks what is really sent over the network.
 */
describe("the ClamAV scanner (real network, clamd protocol)", () => {
  const servers: Server[] = [];
  afterEach(() => { for (const s of servers.splice(0)) s.close(); });

  /** A clamd stand-in: collects the streamed bytes, then answers with `reply` (or never answers, or hangs up). */
  async function clamd(reply: ((received: Buffer) => string) | "silence" | "hangup") {
    const seen: { command: string; received: Buffer; pieces: number }[] = [];
    const server = createServer((socket: Socket) => {
      let buf = Buffer.alloc(0), started = false, pieces = 0;
      const received: Buffer[] = [];
      socket.on("data", (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        if (!started) { if (buf.length < 10) return; if (buf.subarray(0, 10).toString("latin1") !== "zINSTREAM\0") return socket.destroy(); buf = buf.subarray(10); started = true; }
        for (;;) {
          if (buf.length < 4) return;
          const len = buf.readUInt32BE(0);
          if (len === 0) {
            const all = Buffer.concat(received);
            seen.push({ command: "zINSTREAM", received: all, pieces });
            if (reply === "hangup") return socket.destroy();
            if (reply !== "silence") socket.end(reply(all) + "\0");
            return;
          }
          if (buf.length < 4 + len) return;
          received.push(buf.subarray(4, 4 + len)); pieces++; buf = buf.subarray(4 + len);
        }
      });
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { port: (server.address() as { port: number }).port, seen };
  }

  it("sends the whole file in length-prefixed pieces and reads 'OK' as clean", async () => {
    const { port, seen } = await clamd(() => "stream: OK");
    const file = Buffer.concat([jpeg(), Buffer.alloc(10_000, 7)]);
    expect(await new ClamdScanner("127.0.0.1", port, 5000, 1000).scan(file)).toEqual({ status: "clean" });
    expect(seen[0]!.received.equals(file)).toBe(true); // every byte arrived, in order
    expect(seen[0]!.pieces).toBe(Math.ceil(file.length / 1000)); // the chunk size is honoured
  });
  it("reads '<name> FOUND' as infected and returns the name", async () => {
    const { port } = await clamd(() => "stream: Win.Test.EICAR_HDB-1 FOUND");
    expect(await new ClamdScanner("127.0.0.1", port).scan(infectedJpeg())).toEqual({ status: "infected", signature: "Win.Test.EICAR_HDB-1" });
  });
  it("never treats anything else as clean: an error message, garbage, a hang-up, silence or nobody listening", async () => {
    const error = await clamd(() => "INSTREAM size limit exceeded. ERROR");
    expect(await new ClamdScanner("127.0.0.1", error.port).scan(jpeg())).toMatchObject({ status: "unavailable", reason: expect.stringContaining("size limit") });
    const garbage = await clamd(() => "hello");
    expect(await new ClamdScanner("127.0.0.1", garbage.port).scan(jpeg())).toMatchObject({ status: "unavailable" });
    const hangup = await clamd("hangup");
    expect(await new ClamdScanner("127.0.0.1", hangup.port).scan(jpeg())).toMatchObject({ status: "unavailable" });
    const silent = await clamd("silence");
    const started = Date.now();
    expect(await new ClamdScanner("127.0.0.1", silent.port, 300).scan(jpeg())).toEqual({ status: "unavailable", reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(3000); // it gives up on time instead of hanging the upload
    const closed = await clamd(() => "stream: OK");
    const port = closed.port;
    servers.pop()!.close(); // now nothing is listening there
    await new Promise((r) => setTimeout(r, 50));
    expect(await new ClamdScanner("127.0.0.1", port, 2000).scan(jpeg())).toMatchObject({ status: "unavailable" });
  });
});
