/**
 * The well-known encryption keys for tests and local development. They are public on purpose, so production
 * refuses to start with them (startup-check.ts). This is the ONE place they are written in code; .env.example
 * must match (a test checks it), and CI and docker compose read them from .env.example.
 */
export const DEV_MASTER_KEY = Buffer.alloc(32, 1).toString("base64");
export const DEV_INDEX_KEY = Buffer.alloc(32, 2).toString("base64");
export const devKeys = { master: Buffer.from(DEV_MASTER_KEY, "base64"), index: Buffer.from(DEV_INDEX_KEY, "base64") };
