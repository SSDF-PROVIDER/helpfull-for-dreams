/**
 * Wording that people agree to (the claim declaration, the approver confidentiality agreement) is published in numbered versions
 * and never edited: what someone accepted must always be showable later. One definition of that pattern, used by each.
 */
export interface VersionedText<V extends string> {
  /** Every published version, with its paragraphs. */
  versions: Record<V, readonly string[]>;
  /** The version a person must accept today. */
  current: V;
  /** The exact words of a version, or null for one that never existed (not a way into the object's own properties). */
  text: (version: string) => readonly string[] | null;
}

export function versionedText<const T extends Record<string, readonly string[]>>(versions: T, current: keyof T & string): VersionedText<keyof T & string> {
  return { versions, current, text: (version) => (Object.hasOwn(versions, version) ? versions[version]! : null) };
}
