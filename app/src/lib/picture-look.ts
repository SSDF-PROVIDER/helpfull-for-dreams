/** How alike two pictures look, from their 16 x 16 grey dots (pictureLook in id-card.ts): 1 is the same; brightness does not matter. */
export function likeness(a: Uint8Array, b: Uint8Array): number {
  const mean = (x: Uint8Array) => x.reduce((s, v) => s + v, 0) / x.length;
  const ma = mean(a), mb = mean(b);
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { const p = a[i]! - ma, q = b[i]! - mb; ab += p * q; aa += p * p; bb += q * q; }
  return aa === 0 || bb === 0 ? 0 : ab / Math.sqrt(aa * bb);
}
/** Measured on made-up cards of one design: a copy saved again, or with the name changed, is above 0.997; another card is below 0.99. */
export const samePicture = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && likeness(a, b) >= 0.995;
