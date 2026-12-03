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
  group: 'Metal' | 'Plastic' | 'Other';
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
  { id: 'oak', name: 'Oak', density: 0.75, E: 11, nu: 0.35, yield: 40, color: '#b89a72', metalness: 0, roughness: 0.85, group: 'Other' },
];

export const DEFAULT_MATERIAL = 'aluminum_6061';

const byId = new Map(MATERIALS.map((m) => [m.id, m]));

export function getMaterial(id: string | undefined): Material {
  return byId.get(id ?? '') ?? byId.get(DEFAULT_MATERIAL)!;
}

export function isMaterialId(id: string): boolean {
  return byId.has(id);
}
