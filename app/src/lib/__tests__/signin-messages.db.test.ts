import { afterAll, describe, expect, it } from "vitest";
import { POST as studentLogin } from "@/app/api/auth/student/login/route";
import { POST as staffLogin } from "@/app/api/auth/staff/login/route";
import { errorText } from "@/components/client/messages";
import { hasDb, testPool } from "./helpers";
import { makeStudent } from "./students-helper";

/** A failed sign-in names the boxes on that page: student ID and password for students, email, password and code for staff (#153). */
describe.skipIf(!hasDb)("sign-in failure messages", () => {
  const db = testPool();
  afterAll(() => db.end());
  const own = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
  const post = async (handler: (r: Request) => Promise<Response>, path: string, body: unknown) => {
    const r = await handler(new Request(`${own}${path}`, { method: "POST", headers: { origin: own, "content-type": "application/json" }, body: JSON.stringify(body) }));
    return { status: r.status, error: ((await r.json()) as { error: string }).error };
  };

  it("a student with a wrong password is told to check their student ID and password, not an email or code", async () => {
    const { id: studentId } = await makeStudent(db);
    const r = await post(studentLogin as never, "/api/auth/student/login", { studentId, password: "not the right password" });
    expect(r.status).toBe(401);
    const text = errorText(r.error);
    expect(text).toContain("student ID and password");
    expect(text).not.toMatch(/email|code/i);
  });

  it("a staff member is still told to check their email, password and code", async () => {
    const r = await post(staffLogin as never, "/api/auth/staff/login", { email: "nobody@example.org", password: "not the right password", totp: "000000" });
    expect(r.status).toBe(401);
    expect(errorText(r.error)).toContain("email, password and code");
  });
});
