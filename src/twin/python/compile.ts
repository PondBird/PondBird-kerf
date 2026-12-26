/** Turns a Python tree into JavaScript that runs in simulated time: every call is awaited, and loops let time move on. */
import { type Arg, type Expr, type FPart, type Param, type Stmt } from './parse';

interface Scope { kind: 'mod' | 'fn' | 'class'; names: Set<string>; globals: Set<string>; temps: number; self?: string; cls?: string; gen?: boolean }

/** Names a block gives values to. */
function assigned(body: Stmt[], out = new Set<string>(), globals = new Set<string>()): { names: Set<string>; globals: Set<string> } {
  const target = (e: Expr) => { if (e.t === 'name') out.add(e.id); else if (e.t === 'tuple' || e.t === 'list') e.items.forEach(target); else if (e.t === 'star') target(e.a); else walk(e); };
  const walk = (e: Expr | null | undefined): void => {
    if (!e) return;
    switch (e.t) {
      case 'walrus': out.add(e.id); walk(e.a); break;
      case 'attr': walk(e.o); break; case 'index': walk(e.o); walk(e.i); break; case 'slice': walk(e.a); walk(e.b); walk(e.c); break;
      case 'call': walk(e.f); e.args.forEach((a) => walk(a.e)); break; case 'bin': case 'bool': walk(e.a); walk(e.b); break; case 'un': case 'star': walk(e.a); break;
      case 'cmp': walk(e.a); e.rest.forEach((r) => walk(r[1])); break; case 'if': walk(e.c); walk(e.a); walk(e.b); break;
      case 'tuple': case 'list': case 'set': e.items.forEach(walk); break; case 'dict': e.items.forEach(([k, v]) => { walk(k); walk(v); }); break; case 'yield': walk(e.a); break;
    }
  };
  for (const s of body) switch (s.t) {
    case 'assign': s.targets.forEach(target); walk(s.e); break; case 'aug': target(s.target); walk(s.e); break; case 'expr': case 'return': walk(s.e); break;
    case 'if': case 'while': walk(s.c); assigned(s.a, out, globals); assigned(s.b, out, globals); break;
    case 'for': target(s.target); walk(s.iter); assigned(s.a, out, globals); assigned(s.b, out, globals); break;
    case 'def': case 'class': out.add(s.name); break;
    case 'global': case 'nonlocal': s.names.forEach((n) => globals.add(s.t === 'global' ? n : `^${n}`)); break;
    case 'import': s.mods.forEach(([m, as]) => out.add(as ?? m.split('.')[0])); break; case 'from': s.names.forEach(([, as]) => { if (as !== '*') out.add(as); }); break;
    case 'try': assigned(s.a, out, globals); s.excepts.forEach((x) => { if (x.name) out.add(x.name); assigned(x.body, out, globals); }); assigned(s.b, out, globals); assigned(s.fin, out, globals); break;
    case 'with': s.items.forEach(([e, t]) => { walk(e); if (t) target(t); }); assigned(s.body, out, globals); break;
    case 'del': case 'assert': break;
  }
  return { names: out, globals };
}
const hasYield = (body: unknown): boolean => { if (!body || typeof body !== 'object') return false; if (Array.isArray(body)) return body.some(hasYield); const n = body as { t?: string }; if (n.t === 'yield') return true; if (n.t === 'def' || n.t === 'lambda' || n.t === 'class') return false; return Object.values(n).some(hasYield); };

const PLAIN = new Set(['__init__', '__str__', '__repr__', '__enter__', '__exit__', '__iter__', '__next__', '__call__', '__del__']);

export interface Compiled { js: string; modules: { name: string; line: number; guarded: boolean }[]; unknown: { name: string; line: number }[] }

export function compilePython(file: Stmt[], builtins: Set<string>): Compiled {
  const scopes: Scope[] = [], modules: Compiled['modules'] = [], unknown: Compiled['unknown'] = [];
  let star = false, guarded = 0, classes = 0, loops = 0;
  // classes that say what + or == mean need every operator to be able to wait
  const magic = ((): boolean => { const look = (b: Stmt[]): boolean => b.some((s) => (s.t === 'class' ? s.body.some((d) => d.t === 'def' && ((/^__\w+__$/.test(d.name) && !PLAIN.has(d.name)) || d.decos.some((x) => (x.t === 'name' && x.id === 'property') || x.t === 'attr'))) || look(s.body) : 'a' in s && Array.isArray(s.a) ? look(s.a) || ('b' in s && look(s.b as Stmt[])) : 'body' in s ? look(s.body) : false)); return look(file); })();
  const A = magic ? 'await ' : '';
  const q = JSON.stringify, sc = () => scopes[scopes.length - 1], fnScope = () => [...scopes].reverse().find((s) => s.kind !== 'class')!;
  const temp = () => { const s = fnScope(); return `t${++s.temps}`; };

  function ref(id: string): { js: string; dict?: boolean } | null {
    const s = sc();
    if (s.kind === 'class' && s.names.has(id) && !s.globals.has(id)) return { js: `d.get(${q(id)})`, dict: true };
    for (let i = scopes.length - 1; i > 0; i--) { const x = scopes[i]; if (x.kind === 'class') continue; if (x.globals.has(id)) break; if (x.names.has(id)) return { js: `v_${id}` }; }
    return scopes[0].names.has(id) ? { js: `g_${id}` } : null;
  }
  function load(id: string, line: number): string {
    const r = ref(id);
    if (!r) { if (!builtins.has(id) && !star) unknown.push({ name: id, line }); return `$.miss(${q(id)})`; }
    if (r.dict) { const s = scopes.pop()!, outer = ref(id); scopes.push(s); return `(d.has(${q(id)})?${r.js}:${outer ? outer.js : `$.miss(${q(id)})`})`; }
    return `(${r.js}===undefined?$.miss(${q(id)}):${r.js})`;
  }
  const store = (id: string, v: string): string => { const s = sc(); if (s.kind === 'class' && !s.globals.has(id)) return `d.set(${q(id)},${v})`; const r = ref(id); return `${r?.js ?? `g_${id}`}=${v}`; };

  function assign(target: Expr, v: string): string {
    switch (target.t) {
      case 'name': return `${store(target.id, v)};`;
      case 'attr': return `${A}$.setattr(${ex(target.o)},${q(target.id)},${v});`;
      case 'index': return `${A}$.setidx(${ex(target.o)},${ex(target.i)},${v});`;
      case 'tuple': case 'list': { const t = temp(), at = target.items.findIndex((x) => x.t === 'star'); return `${t}=await $.unpack(${v},${target.items.length},${at});${target.items.map((x, i) => assign(x.t === 'star' ? x.a : x, `${t}[${i}]`)).join('')}`; }
      default: return '';
    }
  }
  function args(list: Arg[]): string {
    const pos = list.filter((a) => !a.name && a.star !== 2), kw = list.filter((a) => a.name || a.star === 2);
    const p = pos.some((a) => a.star) ? `await $.spread([${pos.map((a) => `[${a.star ? 1 : 0},${ex(a.e)}]`).join(',')}])` : `[${pos.map((a) => ex(a.e)).join(',')}]`;
    return kw.length ? `${p},{${kw.map((a) => (a.star ? `...$.kws(${ex(a.e)})` : `${q(a.name!)}:${ex(a.e)}`)).join(',')}}` : p;
  }
  const parts = (ps: FPart[]): string => ps.map((p) => (typeof p === 'string' ? q(p) : `${p.text !== undefined ? `${q(p.text)}+` : ''}await $.fmt(${ex(p.e)},${q(p.conv || (p.text !== undefined && !p.spec.length ? 'r' : ''))},${p.spec.length ? parts(p.spec) : '""'})`)).join('+') || '""';

  function ex(e: Expr): string {
    switch (e.t) {
      case 'num': return e.float && Number.isInteger(e.v) ? `$.f(${e.v})` : String(e.v);
      case 'str': return q(e.v); case 'bytes': return `$.b(${q(e.v)})`; case 'fstr': return `(${parts(e.parts)})`; case 'const': return String(e.v);
      case 'name': return load(e.id, e.line);
      case 'attr': return `(${A}$.attr(${ex(e.o)},${q(e.id)}))`;
      case 'index': return `(${A}$.idx(${ex(e.o)},${ex(e.i)}))`;
      case 'slice': return `$.slice(${e.a ? ex(e.a) : 'null'},${e.b ? ex(e.b) : 'null'},${e.c ? ex(e.c) : 'null'})`;
      case 'call': {
        if (e.f.t === 'name' && e.f.id === 'super' && !ref('super')) { const s = [...scopes].reverse().find((x) => x.cls); if (s) return `$.sup(${s.cls},v_${s.self ?? 'self'})`; }
        return e.f.t === 'attr' ? `(await $.callm(${ex(e.f.o)},${q(e.f.id)},${args(e.args)}))` : `(await $.call(${ex(e.f)},${args(e.args)}))`;
      }
      case 'bin': return `(${A}$.bin(${q(e.op)},${ex(e.a)},${ex(e.b)}))`;
      case 'un': return e.op === 'not' ? `(!${tr(e.a)})` : `$.un(${q(e.op)},${ex(e.a)})`;
      case 'bool': { const t = temp(); return e.op === 'and' ? `($.tr(${t}=${ex(e.a)})?${ex(e.b)}:${t})` : `($.tr(${t}=${ex(e.a)})?${t}:${ex(e.b)})`; }
      case 'cmp': { if (e.rest.length === 1) return `(${A}$.cmp(${q(e.rest[0][0])},${ex(e.a)},${ex(e.rest[0][1])}))`; const ts = [temp(), ...e.rest.map(() => temp())]; return `((${ts[0]}=${ex(e.a)},true)&&${e.rest.map(([op, x], i) => `(${ts[i + 1]}=${ex(x)},${A}$.cmp(${q(op)},${ts[i]},${ts[i + 1]}))`).join('&&')})`; }
      case 'if': return `(${tr(e.c)}?${ex(e.a)}:${ex(e.b)})`;
      case 'lambda': return fn('<lambda>', e.params, [{ t: 'return', line: e.line, e: e.body }]);
      case 'tuple': return e.items.some((x) => x.t === 'star') ? `$.t(${spread(e.items)})` : `$.t([${e.items.map(ex).join(',')}])`;
      case 'list': return e.items.some((x) => x.t === 'star') ? `(${spread(e.items)})` : `[${e.items.map(ex).join(',')}]`;
      case 'set': return `$.set(${spread(e.items)})`;
      case 'dict': return `$.dict([${e.items.map(([k, v]) => (k ? `[${ex(k)},${ex(v)}]` : `...$.pairs(${ex(v)})`)).join(',')}])`;
      case 'star': return ex(e.a);
      case 'walrus': return `(${store(e.id, ex(e.a))})`;
      case 'yield': return e.from ? `$.n(yield* $.it(${ex(e.a!)}))` : `$.n(yield ${e.a ? ex(e.a) : 'null'})`;
      case 'comp': {
        // its own little function, whose loop names hide the outer ones
        const names = assigned(e.fors.map((f) => ({ t: 'for', line: e.line, target: f.target, iter: { t: 'const', line: 0, v: null }, a: [], b: [] }) as Stmt)).names, first = ex(e.fors[0].iter);
        scopes.push({ kind: 'fn', names, globals: new Set(), temps: 0 });
        const body = e.fors.reduceRight((inner, f, i) => `{const i${i}=await $.iter(${i ? ex(f.iter) : 'src'});for(;;){let r=i${i}.next();if(r instanceof Promise)r=await r;if(r.done)break;if($.tick(1))await $.y();${assign(f.target, 'r.value')}${f.ifs.map((c) => `if(!${tr(c)})continue;`).join('')}${inner}}}`, e.kind === 'gen' ? `yield ${ex(e.val)};` : e.kind === 'dict' ? `out.push([${ex(e.key!)},${ex(e.val)}]);` : `out.push(${ex(e.val)});`);
        const s = scopes.pop()!, vars = `let ${[...names].map((n) => `v_${n}`).concat(Array.from({ length: s.temps }, (_, i) => `t${i + 1}`)).join(',')};`;
        if (e.kind === 'gen') return `$.gen((async function*(src){${vars}${body}})(${first}))`;
        const list = `(await (async(src)=>{${vars}const out=[];${body}return out;})(${first}))`;
        return e.kind === 'list' ? list : `$.${e.kind}(${list})`;
      }
    }
  }
  const spread = (items: Expr[]) => `await $.spread([${items.map((x) => `[${x.t === 'star' ? 1 : 0},${ex(x)}]`).join(',')}])`;
  /** An expression as a JavaScript true or false. */
  const tr = (e: Expr): string => (e.t === 'cmp' ? ex(e) : e.t === 'un' && e.op === 'not' ? ex(e) : e.t === 'bool' ? `(${tr(e.a)}${e.op === 'and' ? '&&' : '||'}${tr(e.b)})` : `$.tr(${ex(e)})`);

  function fn(name: string, params: Param[], body: Stmt[], cls?: string): string {
    const defs = params.filter((p) => p.def).map((p) => `[${q(p.name)},${ex(p.def!)}]`), found = assigned(body), gen = hasYield(body), names = new Set([...params.map((p) => p.name), ...found.names]);
    for (const g of found.globals) names.delete(g.replace('^', ''));
    const globals = new Set([...found.globals].filter((g) => g[0] !== '^'));
    for (const g of globals) scopes[0].names.add(g);
    scopes.push({ kind: 'fn', names, globals, temps: 0, ...(cls ? { cls, self: params[0]?.name } : {}), gen });
    const inner = block(body), s = scopes.pop()!, own = [...names].filter((n) => !params.some((p) => p.name === n)).map((n) => `v_${n}`).concat(Array.from({ length: s.temps }, (_, i) => `t${i + 1}`));
    const pos = params.filter((p) => !p.star && !p.kwonly), kwonly = params.filter((p) => p.kwonly && !p.star), st = params.find((p) => p.star === 1), ds = params.find((p) => p.star === 2);
    const order = [...pos, ...kwonly, ...(st ? [st] : []), ...(ds ? [ds] : [])];
    return `$.fn(${q(name)},${q(pos.map((p) => p.name))},[${defs.join(',')}],${st ? q(st.name) : 'null'},${q(kwonly.map((p) => p.name))},${ds ? q(ds.name) : 'null'},async function${gen ? '*' : ''}(${order.map((p) => `v_${p.name}`).join(',')}){${own.length ? `let ${own.join(',')};` : ''}if($.tick(1))await $.y();${inner}return null;},${gen})`;
  }

  const block = (b: Stmt[]): string => b.map(st).join('');
  function st(s: Stmt): string {
    const L = `$.ln=${s.line};`;
    switch (s.t) {
      case 'pass': return ''; case 'break': return loopFlags.length && loopFlags[loopFlags.length - 1] ? `${loopFlags[loopFlags.length - 1]}=false;break;` : 'break;'; case 'continue': return 'continue;';
      case 'expr': return `${L}${ex(s.e)};`;
      case 'assign': { if (s.targets.length === 1) return `${L}${assign(s.targets[0], ex(s.e))}`; const t = temp(); return `${L}${t}=${ex(s.e)};${s.targets.map((x) => assign(x, t)).join('')}`; }
      case 'aug': {
        if (s.target.t === 'name') return `${L}${assign(s.target, `${A}$.aug(${q(s.op)},${ex(s.target)},${ex(s.e)})`)}`;
        const o = temp(), k = temp();
        if (s.target.t === 'attr') return `${L}${o}=${ex(s.target.o)};${A}$.setattr(${o},${q(s.target.id)},${A}$.aug(${q(s.op)},${A}$.attr(${o},${q(s.target.id)}),${ex(s.e)}));`;
        if (s.target.t === 'index') return `${L}${o}=${ex(s.target.o)};${k}=${ex(s.target.i)};${A}$.setidx(${o},${k},${A}$.aug(${q(s.op)},${A}$.idx(${o},${k}),${ex(s.e)}));`;
        return '';
      }
      case 'if': return `${L}if(${tr(s.c)}){${block(s.a)}}${s.b.length ? `else{${block(s.b)}}` : ''}`;
      case 'while': case 'for': {
        const flag = s.b.length ? `e${++loops}` : ''; loopFlags.push(flag);
        const cost = Math.min(20, s.a.length + 1), body = block(s.a); let out: string;
        if (s.t === 'while') out = `for(;;){${L}if(!${tr(s.c)})break;if($.tick(${cost}))await $.y();${body}}`;
        else { const k = ++loops; out = `${L}{const i${k}=await $.iter(${ex(s.iter)});for(;;){let r=i${k}.next();if(r instanceof Promise)r=await r;if(r.done)break;if($.tick(${cost}))await $.y();${assign(s.target, 'r.value')}${body}}}`; }
        loopFlags.pop();
        return flag ? `{let ${flag}=true;${out}if(${flag}){${block(s.b)}}}` : out;
      }
      case 'def': { const cls = sc().kind === 'class' ? sc().cls : undefined; let v = fn(s.name, s.params, s.body, cls); for (const d of [...s.decos].reverse()) v = `(await $.call(${ex(d)},[${v}]))`; return `${L}${store(s.name, v)};`; }
      case 'class': {
        const cls = `C${++classes}`, bases = s.bases.map(ex).join(','), found = assigned(s.body);
        scopes.push({ kind: 'class', names: found.names, globals: new Set(), temps: 0, cls });
        const body = block(s.body); scopes.pop();
        let v = `(await $.cls(${q(s.name)},[${bases}],async(d,${cls}_)=>{${cls}=${cls}_;${body}}))`; topVars.push(cls);
        for (const d of [...s.decos].reverse()) v = `(await $.call(${ex(d)},[${v}]))`;
        return `${L}${store(s.name, v)};`;
      }
      case 'return': return `${L}return ${s.e ? ex(s.e) : 'null'};`;
      case 'global': case 'nonlocal': return '';
      case 'import': return L + s.mods.map(([m, as]) => { modules.push({ name: m, line: s.line, guarded: guarded > 0 }); return `${store(as ?? m.split('.')[0], as ? `$.mod(${q(m)})` : `$.root(${q(m)})`)};`; }).join('');
      case 'from': modules.push({ name: s.mod, line: s.line, guarded: guarded > 0 }); return L + (s.names[0][0] === '*' ? ((star = true), `$.star(${q(s.mod)});`) : s.names.map(([n, as]) => `${store(as, `$.from(${q(s.mod)},${q(n)})`)};`).join(''));
      case 'try': {
        guarded++; const a = block(s.a); guarded--;
        const ok = s.b.length ? `e${++loops}` : '';
        const caught = s.excepts.length ? `catch(x_){const x=$.caught(x_);${s.excepts.map((x, i) => `${i ? 'else ' : ''}if(${x.type ? `$.match(x,${ex(x.type)})` : 'true'}){$.now=x;${x.name ? `${store(x.name, 'x.obj')};` : ''}${block(x.body)}}`).join('')}else throw x_;}` : '';
        const core = `try{${a}${ok ? `${ok}=true;` : ''}}${caught}${s.fin.length ? `finally{${block(s.fin)}}` : ''}`;
        return ok ? `{let ${ok}=false;${core}if(${ok}){${block(s.b)}}}` : core;
      }
      case 'raise': return `${L}throw ${s.e ? `await $.raise(${ex(s.e)})` : '$.again()'};`;
      case 'with': { const k = ++loops; const [first, ...rest] = s.items; return `${L}{const m${k}=${ex(first[0])};${first[1] ? assign(first[1], `await $.enter(m${k})`) : `await $.enter(m${k});`}try{${rest.length ? st({ ...s, items: rest }) : block(s.body)}}finally{await $.exit(m${k});}}`; }
      case 'assert': return `${L}if(!${tr(s.e)})throw $.err('AssertionError'${s.msg ? `,${ex(s.msg)}` : ''});`;
      case 'del': return L + s.targets.map((t) => (t.t === 'name' ? `${store(t.id, 'undefined')};` : t.t === 'index' ? `$.del(${ex(t.o)},${ex(t.i)});` : t.t === 'attr' ? `$.delattr(${ex(t.o)},${q(t.id)});` : '')).join('');
    }
  }
  const loopFlags: string[] = [], topVars: string[] = [];

  const top = assigned(file);
  scopes.push({ kind: 'mod', names: top.names, globals: new Set(), temps: 0 });
  // names functions make with "global" count too
  const walk = (b: Stmt[]) => { for (const s of b) { if (s.t === 'def') for (const g of assigned(s.body).globals) if (g[0] !== '^') top.names.add(g); for (const v of Object.values(s)) if (Array.isArray(v) && v.length && typeof v[0] === 'object' && v[0] && 't' in v[0]) walk(v as Stmt[]); } };
  walk(file);
  const body = block(file), t = scopes[0].temps, vars = [...scopes[0].names].map((n) => `g_${n}`).concat(topVars, Array.from({ length: t }, (_, i) => `t${i + 1}`));
  return { js: `${vars.length ? `let ${vars.join(',')};` : ''}${body}`, modules, unknown };
}
