import type { Manifold } from 'manifold-3d';
import { Mesh, MeshStandardMaterial, Group, BufferGeometry, BufferAttribute, Vector3, Color } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { Doc } from './types';
import { worldMatrix, getNode } from './doc';
import { getMaterial } from './materials';
import { worldTriangles } from './analysis';

export interface ExportBody {
  id: string;
  name: string;
  solid: Manifold;
}

export function safeName(s: string) {
  return s.replace(/[^\w\- .()]+/g, '_');
}

export function toSTL(doc: Doc, bodies: ExportBody[]): Blob {
  const tris = bodies.map((b) => worldTriangles(b.solid, worldMatrix(doc, b.id)));
  const count = tris.reduce((n, t) => n + t.length / 9, 0);
  const buf = new ArrayBuffer(84 + count * 50);
  const dv = new DataView(buf);
  const header = `Kerf export: ${doc.name} (units: mm)`.slice(0, 80);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i) & 0x7f);
  dv.setUint32(80, count, true);
  let o = 84;
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), n = new Vector3();
  for (const t of tris) {
    for (let i = 0; i < t.length; i += 9) {
      a.set(t[i], t[i + 1], t[i + 2]);
      b.set(t[i + 3], t[i + 4], t[i + 5]);
      c.set(t[i + 6], t[i + 7], t[i + 8]);
      n.subVectors(c, b).cross(a.clone().sub(b)).normalize();
      for (const v of [n, a, b, c]) {
        dv.setFloat32(o, v.x, true); dv.setFloat32(o + 4, v.y, true); dv.setFloat32(o + 8, v.z, true);
        o += 12;
      }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  }
  return new Blob([buf], { type: 'model/stl' });
}

/** Indexed mesh in world space with shared vertices (keeps the solid watertight). */
function indexedWorldMesh(doc: Doc, b: ExportBody) {
  const mesh = b.solid.getMesh();
  const n = mesh.numProp, P = mesh.vertProperties;
  const m = worldMatrix(doc, b.id);
  const verts: number[] = [];
  const v = new Vector3();
  for (let i = 0; i < P.length; i += n) {
    v.set(P[i], P[i + 1], P[i + 2]).applyMatrix4(m);
    verts.push(v.x, v.y, v.z);
  }
  return { verts, tris: Array.from(mesh.triVerts) };
}

export function toOBJ(doc: Doc, bodies: ExportBody[]): Blob {
  const lines = [`# Kerf export: ${doc.name}`, '# units: millimetres, Z up'];
  let offset = 1;
  for (const b of bodies) {
    const { verts, tris } = indexedWorldMesh(doc, b);
    lines.push(`o ${safeName(b.name)}`);
    for (let i = 0; i < verts.length; i += 3) lines.push(`v ${+verts[i].toFixed(5)} ${+verts[i + 1].toFixed(5)} ${+verts[i + 2].toFixed(5)}`);
    for (let i = 0; i < tris.length; i += 3) lines.push(`f ${tris[i] + offset} ${tris[i + 1] + offset} ${tris[i + 2] + offset}`);
    offset += verts.length / 3;
  }
  return new Blob([lines.join('\n') + '\n'], { type: 'text/plain' });
}

// --- 3MF (zip container, stored without compression) -----------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, f.data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, f.data.length, true);
    cd.setUint32(24, f.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}

const xmlEsc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]!));

export function to3MF(doc: Doc, bodies: ExportBody[]): Blob {
  return package3MF(doc.name, bodies.map((b) => ({ name: b.name, ...indexedWorldMesh(doc, b) })));
}

/** A print plate as 3MF: solids already placed on the bed (corner at 0, 0, bed at z = 0). */
export function toPlate3MF(title: string, parts: Array<{ name: string; solid: Manifold }>): Blob {
  return package3MF(title, parts.map((p) => {
    const mesh = p.solid.getMesh();
    const n = mesh.numProp, P = mesh.vertProperties;
    const verts: number[] = [];
    for (let i = 0; i < P.length; i += n) verts.push(P[i], P[i + 1], P[i + 2]);
    return { name: p.name, verts, tris: Array.from(mesh.triVerts) };
  }));
}

function package3MF(title: string, meshes: Array<{ name: string; verts: number[]; tris: number[] }>): Blob {
  const objects: string[] = [];
  const items: string[] = [];
  meshes.forEach((b, i) => {
    const { verts, tris } = b;
    const vx: string[] = [];
    for (let k = 0; k < verts.length; k += 3) vx.push(`<vertex x="${+verts[k].toFixed(5)}" y="${+verts[k + 1].toFixed(5)}" z="${+verts[k + 2].toFixed(5)}"/>`);
    const tx: string[] = [];
    for (let k = 0; k < tris.length; k += 3) tx.push(`<triangle v1="${tris[k]}" v2="${tris[k + 1]}" v3="${tris[k + 2]}"/>`);
    objects.push(`<object id="${i + 1}" name="${xmlEsc(b.name)}" type="model"><mesh><vertices>${vx.join('')}</vertices><triangles>${tx.join('')}</triangles></mesh></object>`);
    items.push(`<item objectid="${i + 1}"/>`);
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<metadata name="Title">${xmlEsc(title)}</metadata>
<metadata name="Application">Kerf</metadata>
<resources>${objects.join('')}</resources>
<build>${items.join('')}</build>
</model>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  const enc = new TextEncoder();
  const zip = zipStore([
    { name: '[Content_Types].xml', data: enc.encode(types) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: '3D/3dmodel.model', data: enc.encode(model) },
  ]);
  return new Blob([zip as BlobPart], { type: 'model/3mf' });
}

/** glTF binary, converted to metres and Y-up as the format expects. */
export async function toGLB(doc: Doc, bodies: ExportBody[]): Promise<Blob> {
  const root = new Group();
  root.name = doc.name;
  root.rotation.x = -Math.PI / 2;
  root.scale.setScalar(0.001);
  for (const b of bodies) {
    const tri = worldTriangles(b.solid, worldMatrix(doc, b.id));
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(tri, 3));
    g.computeVertexNormals();
    const node = getNode(doc, b.id);
    const mat = getMaterial(node.material);
    const m = new Mesh(g, new MeshStandardMaterial({ color: new Color(node.color ?? mat.color), metalness: mat.metalness, roughness: mat.roughness, ...(mat.opacity ? { transparent: true, opacity: mat.opacity } : {}) }));
    m.name = b.name;
    root.add(m);
  }
  const exporter = new GLTFExporter();
  const result = await exporter.parseAsync(root, { binary: true });
  return new Blob([result as ArrayBuffer], { type: 'model/gltf-binary' });
}

export function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function fileBase(doc: Doc) {
  return safeName(doc.name || 'design').replace(/\s+/g, '-').toLowerCase() || 'design';
}
