/**
 * Designs as text, for storing and for files. A design with the same shape many
 * times over (the scales of a pineapple, a perforated plate) is written with each
 * repeated setting once and a number wherever it is used: gzip looks back only
 * 32 KB, too little to notice that a large shape came before.
 */
import { cleanCircuit } from '../circuit/model';
import type { Doc } from './types';

const REF = '$shared';
/** Shorter designs are written plainly, so any version of Kerf can read them. */
const PLAIN_UP_TO = 100_000;
/** Only settings longer than this are worth a number. */
const LONG = 160;

export function isDoc(doc: unknown): doc is Doc {
  const d = doc as Doc | null;
  return !!d && d.version === 1 && typeof d.nodes === 'object' && !!d.nodes && Array.isArray(d.order);
}

type Loose = Record<string, unknown>;

/** A design as plain JSON, or as { shared, packed } when that is much shorter. */
export function docText(doc: Doc): string {
  const plain = JSON.stringify(doc);
  if (plain.length <= PLAIN_UP_TO) return plain;
  const seen = new Map<string, number>();
  const each = (use: (params: Loose, key: string, json: string) => void) => {
    for (const n of Object.values(doc.nodes) as unknown as Loose[]) {
      const params = n.params as Loose | undefined;
      if (params) for (const [k, v] of Object.entries(params)) if (v && typeof v === 'object') { const json = JSON.stringify(v); if (json.length > LONG) use(n, k, json); }
    }
  };
  each((_n, _k, json) => seen.set(json, (seen.get(json) ?? 0) + 1));
  const shared: string[] = [], at = new Map<string, number>(), swaps = new Map<Loose, Loose>();
  each((n, k, json) => {
    if (seen.get(json)! < 2) return;
    let i = at.get(json);
    if (i === undefined) { i = shared.push(json) - 1; at.set(json, i); }
    const params = swaps.get(n) ?? { ...(n.params as Loose) };
    params[k] = { [REF]: i };
    swaps.set(n, params);
  });
  if (!shared.length) return plain;
  const nodes = Object.fromEntries(Object.entries(doc.nodes).map(([id, n]) => { const params = swaps.get(n as unknown as Loose); return [id, params ? { ...n, params } : n]; }));
  const text = `{"shared":[${shared.join(',')}],"packed":${JSON.stringify({ ...doc, nodes })}}`;
  return text.length < 0.8 * plain.length ? text : plain;
}

/** The design in what docText wrote (already parsed, or as text); null when it is not one. */
export function docFrom(from: unknown): Doc | null {
  let data = from as Loose | null;
  if (typeof from === 'string') { try { data = JSON.parse(from) as Loose; } catch { return null; } }
  if (!data || !Array.isArray(data.shared) || !data.packed) return isDoc(data) ? withCircuits(data) : null;
  const doc = data.packed;
  if (!isDoc(doc)) return null;
  const texts = data.shared.map((v) => JSON.stringify(v));
  for (const n of Object.values(doc.nodes) as unknown as Loose[]) {
    const params = n.params as Loose | undefined;
    if (!params) continue;
    for (const [k, v] of Object.entries(params)) {
      const i = v && typeof v === 'object' ? (v as Loose)[REF] : undefined;
      if (typeof i !== 'number') continue;
      if (texts[i] === undefined) return null;
      // each part its own copy, as it was
      params[k] = JSON.parse(texts[i]);
    }
  }
  return withCircuits(doc);
}

/** Its circuits checked, so one from another version or an edited file cannot break the page. */
function withCircuits(doc: Doc): Doc {
  if (!doc.circuits) return doc;
  const list = Array.isArray(doc.circuits) ? doc.circuits.map(cleanCircuit).filter((c) => !!c) : [];
  if (list.length) doc.circuits = list; else delete doc.circuits;
  return doc;
}

/** A design as the contents of a .kerf file. */
export function docFile(doc: Doc): string {
  const text = docText(doc);
  return text.startsWith('{"shared":') ? `{"format":"kerf","version":2,${text.slice(1)}` : JSON.stringify({ format: 'kerf', version: 1, doc }, null, 1);
}

/** The design in a .kerf file; null when it is not one. */
export function docFromFile(text: string): Doc | null {
  try {
    const data = JSON.parse(text) as Loose;
    return docFrom(data?.format === 'kerf' && data.doc ? data.doc : data);
  } catch {
    return null;
  }
}
