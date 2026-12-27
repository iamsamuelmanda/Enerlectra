import type { Asset } from './operational-api';

export type EquipmentCategoryId =
  | 'all'
  | 'inverters'
  | 'batteries'
  | 'panels'
  | 'charge_controllers'
  | 'monitoring'
  | 'pumps'
  | 'protection'
  | 'organization';

export type EquipmentCatalogSource = 'catalog' | 'organization' | 'custom';

export type EquipmentCatalogEntry = {
  id: string;
  category: Exclude<EquipmentCategoryId, 'all' | 'organization'>;
  assetType: string;
  manufacturer: string;
  model: string;
  specs: string;
  keywords?: string[];
  source: EquipmentCatalogSource;
};

export const EQUIPMENT_CATEGORIES: ReadonlyArray<{
  id: EquipmentCategoryId;
  label: string;
}> = [
  { id: 'all', label: 'All gear' },
  { id: 'inverters', label: 'Inverters' },
  { id: 'batteries', label: 'Batteries' },
  { id: 'panels', label: 'Solar panels' },
  { id: 'charge_controllers', label: 'MPPT & charge' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'pumps', label: 'Solar pumps' },
  { id: 'protection', label: 'Meters & protection' },
  { id: 'organization', label: 'Used by us' },
];

export const COMMON_EQUIPMENT_TYPES: ReadonlyArray<string> = [
  'Hybrid Inverter',
  'Off-Grid Inverter',
  'String Inverter',
  'Inverter / Charger',
  'Lithium Battery',
  'Solar Array',
  'Charge Controller',
  'Monitoring Gateway',
  'Solar Water Pump',
  'Smart Meter',
  'Surge Protection / Isolator',
  'Generator',
];

/**
 * Curated renewable-energy equipment catalog featuring widely deployed
 * inverter, battery, PV panel, MPPT, solar pumping, and metering models.
 */
export const SOLAR_EQUIPMENT_CATALOG: ReadonlyArray<EquipmentCatalogEntry> = [
  // Hybrid & Off-Grid Inverters
  {
    id: 'cat-deye-sun-5k-sg03lp1',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'Deye',
    model: 'SUN-5K-SG03LP1-EU',
    specs: '5 kW · 48V Single-Phase · 2 MPPT · IP65',
    keywords: ['5kw', 'low voltage', 'single phase', 'hybrid'],
    source: 'catalog',
  },
  {
    id: 'cat-deye-sun-8k-sg01lp1',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'Deye',
    model: 'SUN-8K-SG01LP1-EU',
    specs: '8 kW · 48V Single-Phase · 2 MPPT · IP65',
    keywords: ['8kw', 'low voltage', 'single phase', 'hybrid'],
    source: 'catalog',
  },
  {
    id: 'cat-deye-sun-12k-sg04lp3',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'Deye',
    model: 'SUN-12K-SG04LP3-EU',
    specs: '12 kW · 48V Three-Phase · 2 MPPT · IP65',
    keywords: ['12kw', '3 phase', 'three phase', 'commercial'],
    source: 'catalog',
  },
  {
    id: 'cat-sunsynk-5k-ecco',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'Sunsynk',
    model: '5kW ECCO Hybrid',
    specs: '5 kW · 48V Single-Phase · 2 MPPT · Dual AC Out',
    keywords: ['5kw', '5.5kw', 'hybrid', 'sunsynk'],
    source: 'catalog',
  },
  {
    id: 'cat-sunsynk-8k-sg01lp1',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'Sunsynk',
    model: '8kW 1P Hybrid',
    specs: '8 kW · 48V Single-Phase · 2 MPPT · Aux Load',
    keywords: ['8kw', '8.8kw', 'hybrid', 'sunsynk'],
    source: 'catalog',
  },
  {
    id: 'cat-sunsynk-12k-3p',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'Sunsynk',
    model: '12kW 3P Hybrid',
    specs: '12 kW · 48V Three-Phase · 2 MPPT',
    keywords: ['12kw', '3 phase', 'three phase'],
    source: 'catalog',
  },
  {
    id: 'cat-victron-multiplus2-48-5000',
    category: 'inverters',
    assetType: 'Inverter / Charger',
    manufacturer: 'Victron Energy',
    model: 'MultiPlus-II 48/5000/70-50',
    specs: '5,000 VA (4 kW) · 48V · 70A Charger · ESS',
    keywords: ['multiplus', '48/5000', 'victron', 'off-grid', 'ess'],
    source: 'catalog',
  },
  {
    id: 'cat-victron-multiplus2-48-3000',
    category: 'inverters',
    assetType: 'Inverter / Charger',
    manufacturer: 'Victron Energy',
    model: 'MultiPlus-II 48/3000/35-32',
    specs: '3,000 VA (2.4 kW) · 48V · 35A Charger',
    keywords: ['multiplus', '48/3000', 'victron', 'off-grid'],
    source: 'catalog',
  },
  {
    id: 'cat-victron-quattro-48-10000',
    category: 'inverters',
    assetType: 'Inverter / Charger',
    manufacturer: 'Victron Energy',
    model: 'Quattro 48/10000/140-100',
    specs: '10,000 VA · 48V · Dual AC Input · Heavy-Duty Off-Grid',
    keywords: ['quattro', '10kva', 'generator', 'farm', 'lodge'],
    source: 'catalog',
  },
  {
    id: 'cat-growatt-spf-5000es',
    category: 'inverters',
    assetType: 'Off-Grid Inverter',
    manufacturer: 'Growatt',
    model: 'SPF 5000ES',
    specs: '5 kW · 48V Off-Grid · Batteryless Support · 100A MPPT',
    keywords: ['5kw', 'off-grid', 'growatt', 'spf5000'],
    source: 'catalog',
  },
  {
    id: 'cat-growatt-sph-5000tl',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'Growatt',
    model: 'SPH 5000TL BL-UP',
    specs: '5 kW · 48V Hybrid · 2 MPPT · IP65',
    keywords: ['5kw', 'hybrid', 'growatt'],
    source: 'catalog',
  },
  {
    id: 'cat-must-pv18-5048',
    category: 'inverters',
    assetType: 'Off-Grid Inverter',
    manufacturer: 'Must',
    model: 'PV18-5048 VHM',
    specs: '5 kW · 48V High-Freq Off-Grid · Built-in MPPT',
    keywords: ['5kw', 'pv1800', 'must', 'off-grid'],
    source: 'catalog',
  },
  {
    id: 'cat-goodwe-gw5048d-es',
    category: 'inverters',
    assetType: 'Hybrid Inverter',
    manufacturer: 'GoodWe',
    model: 'GW5048D-ES',
    specs: '5 kW · 48V Hybrid · 2 MPPT · Fanless IP65',
    keywords: ['goodwe', 'es series', '5kw'],
    source: 'catalog',
  },
  // String / Commercial Inverters
  {
    id: 'cat-huawei-sun2000-10ktl',
    category: 'inverters',
    assetType: 'String Inverter',
    manufacturer: 'Huawei',
    model: 'SUN2000-10KTL-M1',
    specs: '10 kW · Three-Phase · High-Voltage Hybrid Ready',
    keywords: ['huawei', 'fusionsolar', '10kw', '3 phase', 'grid-tied'],
    source: 'catalog',
  },
  {
    id: 'cat-huawei-sun2000-30ktl',
    category: 'inverters',
    assetType: 'String Inverter',
    manufacturer: 'Huawei',
    model: 'SUN2000-30KTL-M3',
    specs: '30 kW · Three-Phase · 4 MPPT · Commercial Grid-Tied',
    keywords: ['huawei', 'commercial', '30kw', 'string'],
    source: 'catalog',
  },
  {
    id: 'cat-sma-stp10',
    category: 'inverters',
    assetType: 'String Inverter',
    manufacturer: 'SMA',
    model: 'Sunny Tripower 10.0',
    specs: '10 kW · Three-Phase · ShadeFix · German Grid-Tied',
    keywords: ['sma', 'tripower', '10kw', 'commercial'],
    source: 'catalog',
  },
  {
    id: 'cat-fronius-symo-20',
    category: 'inverters',
    assetType: 'String Inverter',
    manufacturer: 'Fronius',
    model: 'Symo 20.0-3-M',
    specs: '20 kW · Three-Phase · SnapINverter Commercial',
    keywords: ['fronius', 'symo', '20kw', 'commercial'],
    source: 'catalog',
  },

  // Lithium Batteries
  {
    id: 'cat-pylontech-us3000c',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Pylontech',
    model: 'US3000C',
    specs: '3.55 kWh · 48V 74Ah LiFePO4 · 3U Rack · CAN/RS485',
    keywords: ['3.5kwh', 'pylon', 'rack', '48v', 'lifepo4'],
    source: 'catalog',
  },
  {
    id: 'cat-pylontech-us5000',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Pylontech',
    model: 'US5000',
    specs: '4.80 kWh · 48V 100Ah LiFePO4 · 80A Rec / 100A Max',
    keywords: ['4.8kwh', '5kwh', 'pylon', 'rack', '48v', 'lifepo4'],
    source: 'catalog',
  },
  {
    id: 'cat-freedom-won-lite-10-8',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Freedom Won',
    model: 'LiTE Home 10/8',
    specs: '10 kWh (8 kWh DoD) · 52V LiFePO4 · Wall Mount',
    keywords: ['freedom', 'lite', '10kwh', 'wall', '52v'],
    source: 'catalog',
  },
  {
    id: 'cat-freedom-won-lite-15-12',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Freedom Won',
    model: 'LiTE Home 15/12',
    specs: '15 kWh (12 kWh DoD) · 52V LiFePO4 · High Throughput',
    keywords: ['freedom', 'lite', '15kwh', 'wall'],
    source: 'catalog',
  },
  {
    id: 'cat-freedom-won-lite-biz-30-24',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Freedom Won',
    model: 'LiTE Business 30/24',
    specs: '30 kWh (24 kWh DoD) · 52V LiFePO4 · Commercial Rack',
    keywords: ['freedom', '30kwh', 'business', 'commercial'],
    source: 'catalog',
  },
  {
    id: 'cat-hubble-am5',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Hubble',
    model: 'AM-5',
    specs: '5.12 kWh · 51.2V 100Ah LiFePO4 · 1C Rating',
    keywords: ['hubble', '5kwh', '51.2v', '1c'],
    source: 'catalog',
  },
  {
    id: 'cat-dyness-a48100',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Dyness',
    model: 'A48100',
    specs: '4.80 kWh · 48V 100Ah LiFePO4 · Modular Stack',
    keywords: ['dyness', '4.8kwh', '5kwh', '48v'],
    source: 'catalog',
  },
  {
    id: 'cat-deye-se-g51-pro',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'Deye',
    model: 'SE-G5.1 Pro-B',
    specs: '5.12 kWh · 51.2V 100Ah LiFePO4 · Rack / Wall',
    keywords: ['deye battery', '5.1kwh', '51.2v'],
    source: 'catalog',
  },
  {
    id: 'cat-byd-lvl-15-4',
    category: 'batteries',
    assetType: 'Lithium Battery',
    manufacturer: 'BYD',
    model: 'Battery-Box LVL 15.4',
    specs: '15.36 kWh · 48V LiFePO4 · Commercial / Residential',
    keywords: ['byd', '15kwh', 'lvl', 'victron compatible'],
    source: 'catalog',
  },

  // Solar Panels (PV Modules)
  {
    id: 'cat-jinko-tiger-neo-550',
    category: 'panels',
    assetType: 'Solar Array',
    manufacturer: 'JinkoSolar',
    model: 'Tiger Neo N-Type 550W',
    specs: '550 Wp · N-Type TOPCon · 21.3% Eff · Mono',
    keywords: ['jinko', 'panel', 'pv', '550w', 'tiger neo'],
    source: 'catalog',
  },
  {
    id: 'cat-jinko-tiger-neo-585',
    category: 'panels',
    assetType: 'Solar Array',
    manufacturer: 'JinkoSolar',
    model: 'Tiger Neo N-Type 585W',
    specs: '585 Wp · N-Type TOPCon · 22.6% Eff · Bifacial/Mono',
    keywords: ['jinko', 'panel', 'pv', '585w', 'tiger neo'],
    source: 'catalog',
  },
  {
    id: 'cat-longi-himo6-585',
    category: 'panels',
    assetType: 'Solar Array',
    manufacturer: 'LONGi Solar',
    model: 'Hi-MO 6 Scientist 585W',
    specs: '585 Wp · HPBC Mono · 22.6% Eff · All-Back-Contact',
    keywords: ['longi', 'himo6', 'panel', 'pv', '585w'],
    source: 'catalog',
  },
  {
    id: 'cat-longi-himo6-440',
    category: 'panels',
    assetType: 'Solar Array',
    manufacturer: 'LONGi Solar',
    model: 'Hi-MO 6 Explorer 440W',
    specs: '440 Wp · HPBC Mono · Compact Residential Roof',
    keywords: ['longi', 'himo6', 'panel', '440w'],
    source: 'catalog',
  },
  {
    id: 'cat-canadian-hiku6-550',
    category: 'panels',
    assetType: 'Solar Array',
    manufacturer: 'Canadian Solar',
    model: 'HiKu6 Mono PERC 550W',
    specs: '550 Wp · Monocrystalline PERC · 144 Half-Cell',
    keywords: ['canadian', 'hiku', 'panel', '550w'],
    source: 'catalog',
  },
  {
    id: 'cat-trina-vertex-585',
    category: 'panels',
    assetType: 'Solar Array',
    manufacturer: 'Trina Solar',
    model: 'Vertex N 585W',
    specs: '585 Wp · N-Type i-TOPCon · Dual-Glass',
    keywords: ['trina', 'vertex', 'panel', '585w'],
    source: 'catalog',
  },
  {
    id: 'cat-ja-deepblue4-585',
    category: 'panels',
    assetType: 'Solar Array',
    manufacturer: 'JA Solar',
    model: 'DeepBlue 4.0 Pro 585W',
    specs: '585 Wp · N-Type Bycium+ · Commercial / Roof',
    keywords: ['ja solar', 'deepblue', 'panel', '585w'],
    source: 'catalog',
  },

  // MPPT Charge Controllers
  {
    id: 'cat-victron-mppt-150-85',
    category: 'charge_controllers',
    assetType: 'Charge Controller',
    manufacturer: 'Victron Energy',
    model: 'SmartSolar MPPT 150/85-Tr',
    specs: '150V Max PV · 85A · 12/24/48V · Bluetooth',
    keywords: ['mppt', 'smartsolar', 'victron', '85a', 'charge controller'],
    source: 'catalog',
  },
  {
    id: 'cat-victron-mppt-250-100',
    category: 'charge_controllers',
    assetType: 'Charge Controller',
    manufacturer: 'Victron Energy',
    model: 'SmartSolar MPPT 250/100-Tr',
    specs: '250V Max PV · 100A · 48V · VE.Can & Bluetooth',
    keywords: ['mppt', 'smartsolar', 'victron', '100a', 'charge controller'],
    source: 'catalog',
  },
  {
    id: 'cat-epever-tracer-4210',
    category: 'charge_controllers',
    assetType: 'Charge Controller',
    manufacturer: 'EPEver',
    model: 'Tracer 4210AN',
    specs: '100V Max PV · 40A · 12/24V · Small Off-Grid / Pump',
    keywords: ['epever', 'tracer', '40a', 'mppt'],
    source: 'catalog',
  },

  // Monitoring & Gateways
  {
    id: 'cat-victron-cerbo-gx',
    category: 'monitoring',
    assetType: 'Monitoring Gateway',
    manufacturer: 'Victron Energy',
    model: 'Cerbo GX',
    specs: 'Venus OS Hub · VRM Cloud · VE.Bus / VE.Can / BMS-Can',
    keywords: ['cerbo', 'gx', 'vrm', 'victron', 'telemetry'],
    source: 'catalog',
  },
  {
    id: 'cat-deye-lsw3',
    category: 'monitoring',
    assetType: 'Monitoring Gateway',
    manufacturer: 'Deye',
    model: 'SolarMan Wi-Fi Logger LSW-3',
    specs: 'RS232 Stick · SolarMan Cloud Monitoring',
    keywords: ['solarman', 'wifi', 'dongle', 'logger', 'deye'],
    source: 'catalog',
  },
  {
    id: 'cat-huawei-smartlogger-3000',
    category: 'monitoring',
    assetType: 'Monitoring Gateway',
    manufacturer: 'Huawei',
    model: 'SmartLogger 3000A',
    specs: 'Up to 80 Inverters · RS485 / MBUS / 4G · Plant Control',
    keywords: ['smartlogger', 'huawei', 'fusionsolar', 'commercial'],
    source: 'catalog',
  },

  // Solar Water Pumps
  {
    id: 'cat-lorentz-ps2-1800',
    category: 'pumps',
    assetType: 'Solar Water Pump',
    manufacturer: 'Lorentz',
    model: 'PS2-1800',
    specs: '1.8 kW · DC Brushless Controller · Borehole / Irrigation',
    keywords: ['lorentz', 'pump', 'borehole', 'water', 'irrigation'],
    source: 'catalog',
  },
  {
    id: 'cat-lorentz-ps2-4000',
    category: 'pumps',
    assetType: 'Solar Water Pump',
    manufacturer: 'Lorentz',
    model: 'PS2-4000',
    specs: '4.0 kW · High-Head Farm Borehole System',
    keywords: ['lorentz', 'pump', 'borehole', 'farm'],
    source: 'catalog',
  },
  {
    id: 'cat-grundfos-sqflex-25',
    category: 'pumps',
    assetType: 'Solar Water Pump',
    manufacturer: 'Grundfos',
    model: 'SQFlex 2.5-2',
    specs: 'Helical Submersible · AC/DC Auto-Switch · Borehole',
    keywords: ['grundfos', 'sqflex', 'borehole', 'submersible'],
    source: 'catalog',
  },

  // Protection & Metering
  {
    id: 'cat-chint-ddsu666',
    category: 'protection',
    assetType: 'Smart Meter',
    manufacturer: 'Chint',
    model: 'DDSU666-H',
    specs: 'Single-Phase DIN Meter · RS485 CT · Export Limiting',
    keywords: ['ct meter', 'smart meter', 'chint', 'export'],
    source: 'catalog',
  },
  {
    id: 'cat-acrel-adl400n',
    category: 'protection',
    assetType: 'Smart Meter',
    manufacturer: 'Acrel',
    model: 'ADL400N-CT',
    specs: 'Three-Phase DIN Meter · RS485 · Commercial CTs',
    keywords: ['acrel', '3 phase meter', 'smart meter', 'ct'],
    source: 'catalog',
  },
  {
    id: 'cat-suntree-dc-spd',
    category: 'protection',
    assetType: 'Surge Protection / Isolator',
    manufacturer: 'Suntree',
    model: 'SUP2H-PV 1000V DC SPD',
    specs: 'Type 2 DC Surge Arrester · 1000V PV Combiner Box',
    keywords: ['spd', 'surge', 'combiner', 'isolator', 'dc protection'],
    source: 'catalog',
  },
];

function clean(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function entryKey(entry: { assetType: string; manufacturer: string; model: string }): string {
  return [
    clean(entry.manufacturer).toLowerCase(),
    clean(entry.model).toLowerCase(),
    clean(entry.assetType).toLowerCase(),
  ].join('|');
}

export function inferEquipmentCategory(assetType: string): Exclude<EquipmentCategoryId, 'all' | 'organization'> {
  const lower = assetType.toLowerCase();
  if (lower.includes('battery') || lower.includes('bess') || lower.includes('storage')) return 'batteries';
  if (lower.includes('panel') || lower.includes('solar array') || lower.includes('pv module')) return 'panels';
  if (lower.includes('mppt') || lower.includes('charge controller')) return 'charge_controllers';
  if (lower.includes('monitor') || lower.includes('logger') || lower.includes('gateway') || lower.includes('cerbo')) return 'monitoring';
  if (lower.includes('pump') || lower.includes('borehole')) return 'pumps';
  if (lower.includes('meter') || lower.includes('surge') || lower.includes('isolator') || lower.includes('breaker') || lower.includes('spd')) return 'protection';
  return 'inverters';
}

/**
 * Turns previously registered organization assets + custom org templates
 * into searchable catalog entries, deduplicating against the built-in catalog.
 */
export function buildOrganizationCatalogEntries(
  existingAssets: ReadonlyArray<Pick<Asset, 'asset_type' | 'manufacturer' | 'model'>>,
  customEntries: ReadonlyArray<EquipmentCatalogEntry> = [],
): EquipmentCatalogEntry[] {
  const builtInKeys = new Set(SOLAR_EQUIPMENT_CATALOG.map(entryKey));
  const seen = new Set<string>();
  const results: EquipmentCatalogEntry[] = [];

  for (const custom of customEntries) {
    const key = entryKey(custom);
    if (!custom.assetType.trim() || builtInKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    results.push({ ...custom, source: 'custom' });
  }

  for (const asset of existingAssets) {
    const assetType = clean(asset.asset_type);
    const manufacturer = clean(asset.manufacturer);
    const model = clean(asset.model);
    if (!assetType || (!manufacturer && !model)) continue;
    const candidate: EquipmentCatalogEntry = {
      id: `org-${entryKey({ assetType, manufacturer, model })}`,
      category: inferEquipmentCategory(assetType),
      assetType,
      manufacturer: manufacturer || 'Unbranded',
      model: model || assetType,
      specs: 'Previously registered in this business',
      source: 'organization',
    };
    const key = entryKey(candidate);
    if (builtInKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    results.push(candidate);
  }

  return results;
}

export function mergeEquipmentCatalog(
  existingAssets: ReadonlyArray<Pick<Asset, 'asset_type' | 'manufacturer' | 'model'>>,
  customEntries: ReadonlyArray<EquipmentCatalogEntry> = [],
): EquipmentCatalogEntry[] {
  const orgEntries = buildOrganizationCatalogEntries(existingAssets, customEntries);
  return [...orgEntries, ...SOLAR_EQUIPMENT_CATALOG];
}

function scoreEntry(entry: EquipmentCatalogEntry, tokens: string[]): number {
  if (tokens.length === 0) {
    return entry.source === 'custom' ? 20 : entry.source === 'organization' ? 10 : 1;
  }
  const manufacturer = entry.manufacturer.toLowerCase();
  const model = entry.model.toLowerCase();
  const assetType = entry.assetType.toLowerCase();
  const specs = entry.specs.toLowerCase();
  const keywords = (entry.keywords ?? []).join(' ').toLowerCase();
  const combined = `${manufacturer} ${model} ${assetType} ${specs} ${keywords}`;

  let score = 0;
  for (const token of tokens) {
    if (!combined.includes(token)) return -1;
    if (model === token) score += 100;
    else if (model.startsWith(token)) score += 60;
    else if (model.includes(token)) score += 35;

    if (manufacturer === token) score += 70;
    else if (manufacturer.startsWith(token)) score += 45;
    else if (manufacturer.includes(token)) score += 25;

    if (assetType.includes(token)) score += 18;
    if (keywords.includes(token)) score += 12;
    if (specs.includes(token)) score += 8;
  }

  if (entry.source === 'custom') score += 8;
  else if (entry.source === 'organization') score += 4;
  return score;
}

export function searchEquipmentCatalog(
  entries: ReadonlyArray<EquipmentCatalogEntry>,
  options: {
    query?: string;
    category?: EquipmentCategoryId;
    limit?: number;
  } = {},
): EquipmentCatalogEntry[] {
  const category = options.category ?? 'all';
  const tokens = clean(options.query)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  const filtered = entries.filter((entry) => {
    if (category === 'all') return true;
    if (category === 'organization') return entry.source === 'organization' || entry.source === 'custom';
    return entry.category === category;
  });

  const ranked: Array<{ entry: EquipmentCatalogEntry; score: number }> = [];
  for (const entry of filtered) {
    const score = scoreEntry(entry, tokens);
    if (score >= 0) ranked.push({ entry, score });
  }

  if (tokens.length > 0) {
    ranked.sort((a, b) => b.score - a.score || a.entry.manufacturer.localeCompare(b.entry.manufacturer));
  }

  const limit = options.limit ?? 30;
  return ranked.slice(0, limit).map((item) => item.entry);
}

/**
 * Splits a free-text catalog miss (e.g. "Sigenergy SigenStor 10kW") into sensible
 * starting manufacturer + model suggestions when the user switches to custom entry.
 */
export function suggestCustomDraftFromQuery(rawQuery: string): {
  assetType: string;
  manufacturer: string;
  model: string;
} {
  const trimmed = clean(rawQuery);
  if (!trimmed) return { assetType: '', manufacturer: '', model: '' };
  const lower = trimmed.toLowerCase();
  let inferredType = '';
  if (lower.includes('battery') || lower.includes('kwh') || lower.includes('lifepo4')) inferredType = 'Lithium Battery';
  else if (lower.includes('panel') || lower.includes('wp') || lower.includes('mono') || lower.includes('solar array')) inferredType = 'Solar Array';
  else if (lower.includes('pump') || lower.includes('borehole')) inferredType = 'Solar Water Pump';
  else if (lower.includes('mppt') || lower.includes('controller')) inferredType = 'Charge Controller';
  else if (lower.includes('meter')) inferredType = 'Smart Meter';
  else if (lower.includes('inverter') || /\b\d+\s*(k|kw|kva)\b/i.test(trimmed)) inferredType = 'Hybrid Inverter';

  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return {
      assetType: inferredType,
      manufacturer: parts[0],
      model: parts.slice(1).join(' '),
    };
  }
  return {
    assetType: inferredType,
    manufacturer: trimmed,
    model: '',
  };
}

const CUSTOM_CATALOG_STORAGE_PREFIX = 'enerlectra.custom-equipment-catalog.v1.';

function storageKey(organizationId: string | null | undefined): string {
  const org = clean(organizationId) || 'default';
  return `${CUSTOM_CATALOG_STORAGE_PREFIX}${org}`;
}

export function loadCustomEquipmentCatalog(
  organizationId: string | null | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof window !== 'undefined' ? window.localStorage : null,
): EquipmentCatalogEntry[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(storageKey(organizationId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is EquipmentCatalogEntry =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof item.assetType === 'string' &&
          typeof item.manufacturer === 'string' &&
          typeof item.model === 'string',
      )
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id : `custom-${entryKey(item)}`,
        category: inferEquipmentCategory(item.assetType),
        assetType: clean(item.assetType),
        manufacturer: clean(item.manufacturer),
        model: clean(item.model),
        specs: clean(item.specs) || 'Saved custom model',
        source: 'custom' as const,
      }))
      .filter((item) => Boolean(item.assetType) && (Boolean(item.manufacturer) || Boolean(item.model)));
  } catch {
    return [];
  }
}

export function rememberCustomEquipmentEntry(
  organizationId: string | null | undefined,
  input: { assetType: string; manufacturer: string; model: string },
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined = typeof window !== 'undefined' ? window.localStorage : null,
): EquipmentCatalogEntry | null {
  const assetType = clean(input.assetType);
  const manufacturer = clean(input.manufacturer);
  const model = clean(input.model);
  if (!assetType || (!manufacturer && !model)) return null;

  const builtInMatch = SOLAR_EQUIPMENT_CATALOG.some(
    (item) => entryKey(item) === entryKey({ assetType, manufacturer, model }),
  );
  if (builtInMatch) return null;

  const nextEntry: EquipmentCatalogEntry = {
    id: `custom-${entryKey({ assetType, manufacturer, model })}`,
    category: inferEquipmentCategory(assetType),
    assetType,
    manufacturer: manufacturer || 'Custom',
    model: model || assetType,
    specs: 'Saved custom model',
    source: 'custom',
  };

  if (!storage) return nextEntry;
  try {
    const existing = loadCustomEquipmentCatalog(organizationId, storage);
    const deduped = existing.filter((item) => entryKey(item) !== entryKey(nextEntry));
    const updated = [nextEntry, ...deduped].slice(0, 40);
    storage.setItem(storageKey(organizationId), JSON.stringify(updated));
  } catch {
    // Ignore storage quota or private-mode failures cleanly.
  }
  return nextEntry;
}
