export interface Material {
  id: string;
  name: string;
  /** Density in g/cm³. */
  density: number;
  /** Young's modulus in GPa. */
  E: number;
  /** Poisson's ratio. */
  nu: number;
  /** Yield (or, for brittle and printed plastics, tensile) strength in MPa. */
  yield: number;
  color: string;
  metalness: number;
  roughness: number;
  group: 'Metal' | 'Plastic' | 'Rubber and foam' | 'Glass' | 'Other';
  /** Sliding friction against most other materials, for Physics (typical dry values). */
  friction?: number;
  /** How solid it looks, 0 to 1, for what you can see through; left out for the rest. */
  opacity?: number;
  /** How much of its speed something keeps when it bounces off this (0 to 1), for Physics. */
  restitution?: number;
}

export const MATERIALS: Material[] = [
  { id: 'aluminum_6061', name: 'Aluminium 6061-T6', density: 2.7, E: 68.9, nu: 0.33, yield: 276, color: '#b7c0c8', metalness: 0.35, roughness: 0.45, group: 'Metal' },
  { id: 'aluminum_7075', name: 'Aluminium 7075-T6', density: 2.81, E: 71.7, nu: 0.33, yield: 503, color: '#aeb7bf', metalness: 0.35, roughness: 0.45, group: 'Metal' },
  { id: 'steel_1018', name: 'Mild steel 1018', density: 7.87, E: 205, nu: 0.29, yield: 370, color: '#8d969d', metalness: 0.4, roughness: 0.5, group: 'Metal' },
  { id: 'steel_4140', name: 'Alloy steel 4140', density: 7.85, E: 205, nu: 0.29, yield: 655, color: '#80888f', metalness: 0.4, roughness: 0.5, group: 'Metal' },
  { id: 'stainless_304', name: 'Stainless steel 304', density: 8.0, E: 193, nu: 0.29, yield: 215, color: '#a6adb3', metalness: 0.45, roughness: 0.35, group: 'Metal' },
  { id: 'stainless_316', name: 'Stainless steel 316', density: 8.0, E: 193, nu: 0.3, yield: 205, color: '#a2a9af', metalness: 0.45, roughness: 0.35, group: 'Metal' },
  { id: 'brass_c360', name: 'Brass C360', density: 8.5, E: 97, nu: 0.31, yield: 310, color: '#c4a352', metalness: 0.5, roughness: 0.4, group: 'Metal' },
  { id: 'copper_c110', name: 'Copper C110', density: 8.96, E: 115, nu: 0.33, yield: 69, color: '#b9775a', metalness: 0.5, roughness: 0.4, group: 'Metal' },
  { id: 'titanium_ti64', name: 'Titanium Ti-6Al-4V', density: 4.43, E: 113.8, nu: 0.342, yield: 880, color: '#9b978f', metalness: 0.4, roughness: 0.5, group: 'Metal' },
  { id: 'pla', name: 'PLA', density: 1.24, E: 3.5, nu: 0.36, yield: 50, color: '#dfe3e6', metalness: 0, roughness: 0.7, group: 'Plastic' },
  { id: 'petg', name: 'PETG', density: 1.27, E: 2.1, nu: 0.38, yield: 50, color: '#cfdde2', metalness: 0, roughness: 0.55, group: 'Plastic' },
  { id: 'abs', name: 'ABS', density: 1.04, E: 2.2, nu: 0.35, yield: 40, color: '#d9d6cf', metalness: 0, roughness: 0.7, group: 'Plastic' },
  { id: 'nylon_pa12', name: 'Nylon PA12', density: 1.01, E: 1.7, nu: 0.39, yield: 48, color: '#e4e1d8', metalness: 0, roughness: 0.8, group: 'Plastic' },
  { id: 'acetal_pom', name: 'Acetal (POM)', density: 1.41, E: 2.8, nu: 0.35, yield: 65, color: '#ecebe6', metalness: 0, roughness: 0.5, group: 'Plastic' },
  { id: 'polycarbonate', name: 'Polycarbonate', density: 1.2, E: 2.35, nu: 0.37, yield: 62, color: '#d5dde3', metalness: 0, roughness: 0.4, group: 'Plastic' },
  { id: 'tpu', name: 'TPU 95A (flexible)', density: 1.21, E: 0.026, nu: 0.48, yield: 35, color: '#5d6b78', metalness: 0, roughness: 0.75, group: 'Rubber and foam', friction: 0.8, restitution: 0.55 },
  { id: 'rubber', name: 'Rubber (EPDM, 60A)', density: 1.1, E: 0.005, nu: 0.49, yield: 12, color: '#2c2f33', metalness: 0, roughness: 0.9, group: 'Rubber and foam', friction: 1.0, restitution: 0.75 },
  { id: 'silicone', name: 'Silicone rubber (40A)', density: 1.15, E: 0.0015, nu: 0.49, yield: 7, color: '#d8603f', metalness: 0, roughness: 0.8, group: 'Rubber and foam', friction: 1.1, restitution: 0.6 },
  { id: 'eva_foam', name: 'EVA foam', density: 0.1, E: 0.0008, nu: 0.3, yield: 1.5, color: '#7aa36b', metalness: 0, roughness: 0.95, group: 'Rubber and foam', friction: 0.7, restitution: 0.15 },
  { id: 'oak', name: 'Oak', density: 0.75, E: 11, nu: 0.35, yield: 40, color: '#b89a72', metalness: 0, roughness: 0.85, group: 'Other' },
  // ordinary float glass, and toughened glass as in car windows: they break instead of bending
  { id: 'glass', name: 'Glass (clear)', density: 2.5, E: 70, nu: 0.22, yield: 45, color: '#cfe4e3', metalness: 0, roughness: 0.04, group: 'Glass', opacity: 0.24, friction: 0.4, restitution: 0.65 },
  { id: 'glass_tinted', name: 'Glass (tinted, toughened)', density: 2.5, E: 70, nu: 0.22, yield: 120, color: '#1b2329', metalness: 0, roughness: 0.05, group: 'Glass', opacity: 0.91, friction: 0.4, restitution: 0.65 },
];

/** Below this stiffness (GPa) a part bends visibly under its own weight and small loads: Physics lets it flex. */
export const SOFT_E = 0.1;

/** Friction and bounce for Physics, from the material's own values or its kind. */
export function surfaceOf(m: Material): { friction: number; restitution: number } {
  const byGroup = { Metal: [0.45, 0.5], Plastic: [0.35, 0.5], 'Rubber and foam': [0.9, 0.6], Glass: [0.4, 0.65], Other: [0.45, 0.4] }[m.group];
  return { friction: m.friction ?? byGroup[0], restitution: m.restitution ?? byGroup[1] };
}

export const DEFAULT_MATERIAL = 'aluminum_6061';

const byId = new Map(MATERIALS.map((m) => [m.id, m]));

export function getMaterial(id: string | undefined): Material {
  return byId.get(id ?? '') ?? byId.get(DEFAULT_MATERIAL)!;
}

/** Everyday names for materials, for models that say "steel" or "wood". */
const PLAIN: Record<string, string> = {
  aluminum: 'aluminum_6061', aluminium: 'aluminum_6061', steel: 'steel_1018', iron: 'steel_1018', metal: 'steel_1018', stainless: 'stainless_304', stainless_steel: 'stainless_304',
  brass: 'brass_c360', copper: 'copper_c110', titanium: 'titanium_ti64', nylon: 'nylon_pa12', acetal: 'acetal_pom', pom: 'acetal_pom', plastic: 'abs', acrylic: 'polycarbonate',
  foam: 'eva_foam', wood: 'oak', tinted_glass: 'glass_tinted', tpu_95a: 'tpu',
};

/** The material a word means: its id, or an everyday name for it. Unknown words come back as they are. */
export function materialNamed(word: string): string {
  const w = word.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return byId.has(word) ? word : byId.has(w) ? w : PLAIN[w] ?? word;
}

export function isMaterialId(id: string): boolean {
  return byId.has(id);
}
