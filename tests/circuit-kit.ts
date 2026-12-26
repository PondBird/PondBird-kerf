/** Builds a circuit from a short list: parts as [type, ref, options], wires as 'A.pin B.pin'. */
import { addPart, connect, newCircuit, setProgram } from '../src/circuit/model';
import { CircuitSim } from '../src/circuit/sim';
import type { Circuit, Language } from '../src/circuit/types';
import { DirectBoard } from '../src/twin/board';

export function build(parts: [string, string?, Record<string, string>?][], wires: string[], code: Record<string, string | [Language, string]> = {}, name = 'Test'): Circuit {
  const c = newCircuit(name);
  for (const [type, ref, opts] of parts) addPart(c, { type, ...(ref ? { ref } : {}), ...(opts ? { opts } : {}) });
  for (const w of wires) { const [a, b] = w.trim().split(/\s+/); connect(c, a, b); }
  for (const [ref, p] of Object.entries(code)) setProgram(c, ref, typeof p === 'string' ? { language: 'arduino', code: p } : { language: p[0], code: p[1] });
  return c;
}
export async function sim(...circuits: Circuit[]) {
  const s = new CircuitSim(circuits, { makeBoard: () => new DirectBoard() });
  await s.load();
  const key = (ref: string, c = circuits[0]) => `${c.id}/${ref}`;
  return Object.assign(s, {
    key,
    part: (ref: string, c = circuits[0]) => s.live.get(key(ref, c))!,
    set: (ref: string, ctl: string, v: number, c = circuits[0]) => s.setControl(key(ref, c), ctl, v),
    out: (ref: string, c = circuits[0]) => s.boards.find((b) => b.key === key(ref, c))!.serialOut,
    notes: () => s.problems.map((p) => p.text).join('\n'),
    errors: () => s.boards.map((b) => b.status.error?.message).filter(Boolean).join('\n'),
  });
}
