import type { Db } from "./db-types";
import type { Role } from "./permissions";

/** Gives a person a role. The database refuses student + staff on one person. */
export async function assignRole(db: Db, personId: string, role: Role): Promise<void> {
  await db.query("INSERT INTO users (person_id, role) VALUES ($1, $2) ON CONFLICT DO NOTHING", [personId, role]);
}

export async function rolesOf(db: Db, personId: string): Promise<Role[]> {
  const { rows } = await db.query<{ role: Role }>(
    "SELECT role FROM users WHERE person_id = $1 AND status = 'active' ORDER BY role",
    [personId],
  );
  return rows.map((r) => r.role);
}
