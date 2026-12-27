import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowLeft, Check, Cpu, Pencil, Plus, Search, X } from 'lucide-react';
import {
  COMMON_EQUIPMENT_TYPES,
  EQUIPMENT_CATEGORIES,
  loadCustomEquipmentCatalog,
  mergeEquipmentCatalog,
  searchEquipmentCatalog,
  suggestCustomDraftFromQuery,
  type EquipmentCatalogEntry,
  type EquipmentCategoryId,
} from '@/lib/equipment-catalog';
import type { Asset } from '@/lib/operational-api';

type PickerMode = 'browse' | 'selected' | 'custom';

export type EquipmentSelection = {
  assetType: string;
  manufacturer: string;
  model: string;
};

type Props = {
  assetType: string;
  manufacturer: string;
  model: string;
  onChange: (next: EquipmentSelection) => void;
  existingAssets?: Asset[];
  organizationId?: string | null;
  rememberCustom: boolean;
  onRememberCustomChange: (remember: boolean) => void;
  catalogVersion?: number;
  onPickComplete?: () => void;
};

export default function EquipmentCatalogPicker({
  assetType,
  manufacturer,
  model,
  onChange,
  existingAssets = [],
  organizationId,
  rememberCustom,
  onRememberCustomChange,
  catalogVersion = 0,
  onPickComplete,
}: Props) {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<EquipmentCategoryId>('all');
  const [mode, setMode] = useState<PickerMode>(() =>
    assetType.trim() || manufacturer.trim() || model.trim() ? 'custom' : 'browse',
  );
  const [selectedEntry, setSelectedEntry] = useState<EquipmentCatalogEntry | null>(null);
  const [editingSelectedDetails, setEditingSelectedDetails] = useState(false);

  // Reset picker cleanly when the parent form resets after a successful save
  useEffect(() => {
    if (!assetType.trim() && !manufacturer.trim() && !model.trim() && mode === 'selected') {
      setSelectedEntry(null);
      setEditingSelectedDetails(false);
      setQuery('');
      setMode('browse');
    }
  }, [assetType, manufacturer, model, mode]);

  const customEntries = useMemo(
    () => loadCustomEquipmentCatalog(organizationId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [organizationId, catalogVersion],
  );

  const allEntries = useMemo(
    () => mergeEquipmentCatalog(existingAssets, customEntries),
    [existingAssets, customEntries],
  );

  const hasOrganizationEntries = useMemo(
    () => allEntries.some((entry) => entry.source === 'organization' || entry.source === 'custom'),
    [allEntries],
  );

  const visibleCategories = useMemo(
    () =>
      EQUIPMENT_CATEGORIES.filter(
        (item) => item.id !== 'organization' || hasOrganizationEntries,
      ),
    [hasOrganizationEntries],
  );

  const matches = useMemo(
    () => searchEquipmentCatalog(allEntries, { query, category, limit: 32 }),
    [allEntries, query, category],
  );

  const selectEntry = (entry: EquipmentCatalogEntry) => {
    setSelectedEntry(entry);
    setEditingSelectedDetails(false);
    setMode('selected');
    onChange({
      assetType: entry.assetType,
      manufacturer: entry.manufacturer,
      model: entry.model,
    });
    onPickComplete?.();
  };

  const switchToCustom = () => {
    const draft = query.trim() ? suggestCustomDraftFromQuery(query) : null;
    if (draft && !assetType.trim() && !manufacturer.trim() && !model.trim()) {
      onChange(draft);
    }
    setSelectedEntry(null);
    setEditingSelectedDetails(false);
    setMode('custom');
  };

  const switchToBrowse = () => {
    setMode('browse');
    setEditingSelectedDetails(false);
  };

  if (mode === 'selected' && selectedEntry) {
    return (
      <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5" data-testid="selected-equipment-card">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
              <Check size={14} aria-hidden="true" /> Chosen from catalog
            </span>
            <p className="m-0 mt-1 break-words text-sm font-semibold text-slate-900">
              {manufacturer || selectedEntry.manufacturer} {model || selectedEntry.model}
            </p>
            <p className="m-0 mt-0.5 break-words text-xs text-slate-600">
              {assetType || selectedEntry.assetType} · {selectedEntry.specs}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="button button-light min-h-[36px] px-3 text-xs"
              onClick={() => setEditingSelectedDetails((open) => !open)}
            >
              <Pencil size={13} aria-hidden="true" /> {editingSelectedDetails ? 'Done adjusting' : 'Adjust details'}
            </button>
            <button
              type="button"
              className="button button-light min-h-[36px] px-3 text-xs"
              onClick={() => {
                onChange({ assetType: '', manufacturer: '', model: '' });
                setSelectedEntry(null);
                setEditingSelectedDetails(false);
                setMode('browse');
              }}
            >
              Change model
            </button>
          </div>
        </div>

        {editingSelectedDetails && (
          <div className="space-y-3 border-t border-slate-200 pt-3">
            <label className="field-wrap">
              <span className="field-label">Equipment type</span>
              <input
                className="field"
                value={assetType}
                onChange={(e) => onChange({ assetType: e.target.value, manufacturer, model })}
                required
              />
            </label>
            <div className="two-fields">
              <label className="field-wrap">
                <span className="field-label">Manufacturer</span>
                <input
                  className="field"
                  value={manufacturer}
                  onChange={(e) => onChange({ assetType, manufacturer: e.target.value, model })}
                />
              </label>
              <label className="field-wrap">
                <span className="field-label">Model</span>
                <input
                  className="field"
                  value={model}
                  onChange={(e) => onChange({ assetType, manufacturer, model: e.target.value })}
                />
              </label>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (mode === 'custom') {
    return (
      <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5" data-testid="custom-equipment-fields">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="m-0 text-sm font-semibold text-slate-900">Enter equipment details</p>
            <p className="m-0 text-xs text-slate-600">
              Add a model that isn’t in the standard catalog yet.
            </p>
          </div>
          <button
            type="button"
            className="button button-light min-h-[36px] px-3 text-xs"
            onClick={switchToBrowse}
          >
            <ArrowLeft size={13} aria-hidden="true" /> Browse catalog
          </button>
        </div>

        <div className="space-y-1.5">
          <span className="field-label block">Quick equipment type</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Common equipment types">
            {COMMON_EQUIPMENT_TYPES.slice(0, 8).map((preset) => {
              const active = assetType.trim().toLowerCase() === preset.toLowerCase();
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onChange({ assetType: preset, manufacturer, model })}
                  className={`min-h-[36px] rounded-md border px-2.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
        </div>

        <label className="field-wrap">
          <span className="field-label">Equipment type</span>
          <input
            className="field"
            value={assetType}
            onChange={(e) => onChange({ assetType: e.target.value, manufacturer, model })}
            placeholder="e.g. Hybrid Inverter, Lithium Battery, Solar Array"
            required
          />
        </label>

        <div className="two-fields">
          <label className="field-wrap">
            <span className="field-label">Manufacturer</span>
            <input
              className="field"
              value={manufacturer}
              onChange={(e) => onChange({ assetType, manufacturer: e.target.value, model })}
              placeholder="e.g. Sigenergy, Deye, Victron Energy"
            />
          </label>
          <label className="field-wrap">
            <span className="field-label">Model</span>
            <input
              className="field"
              value={model}
              onChange={(e) => onChange({ assetType, manufacturer, model: e.target.value })}
              placeholder="e.g. SigenStor EC 10.0 SP"
            />
          </label>
        </div>

        <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
          <input
            type="checkbox"
            checked={rememberCustom}
            onChange={(e) => onRememberCustomChange(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300"
          />
          <span>Save this model to our quick-pick catalog for next time</span>
        </label>
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5" data-testid="equipment-catalog-picker">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <label htmlFor={searchId} className="m-0 block text-sm font-semibold text-slate-900">
            Choose from equipment catalog
          </label>
          <p className="m-0 text-xs text-slate-600">
            Search brand, model or type to auto-fill details — or add custom gear if needed.
          </p>
        </div>
        <button
          type="button"
          className="button button-light min-h-[36px] px-3 text-xs"
          onClick={switchToCustom}
        >
          <Plus size={14} aria-hidden="true" /> Can’t find it? Add custom
        </button>
      </div>

      <div className="relative">
        <Search
          size={16}
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
        />
        <input
          id={searchId}
          type="search"
          className="field w-full !pl-10 !pr-10"
          placeholder="Search e.g. Deye 8kW, Pylontech US5000, Jinko 550W, Victron MPPT"
          value={query}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (matches.length > 0) selectEntry(matches[0]);
            }
          }}
        />
        {query && (
          <button
            type="button"
            aria-label="Clear catalog search"
            className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            onClick={() => setQuery('')}
          >
            <X size={15} />
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter equipment by category">
        {visibleCategories.map((item) => {
          const active = category === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => setCategory(item.id)}
              className={`min-h-[36px] rounded-md border px-2.5 text-xs font-medium transition-colors ${
                active
                  ? 'border-slate-900 bg-slate-900 text-white'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
        {matches.length === 0 ? (
          <div className="space-y-2 p-4 text-center">
            <p className="m-0 text-sm font-medium text-slate-900">
              No catalog match for “{query.trim()}”.
            </p>
            <p className="m-0 text-xs text-slate-600">
              Add it once below and Enerlectra will keep it ready in your quick-pick list next time.
            </p>
            <button
              type="button"
              className="button button-dark min-h-[36px] px-3 text-xs"
              onClick={switchToCustom}
            >
              <Plus size={14} aria-hidden="true" /> Add “{query.trim()}” as custom equipment
            </button>
          </div>
        ) : (
          matches.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => selectEntry(entry)}
              className="flex min-h-[48px] w-full items-start gap-3 px-3 py-2.5 text-left transition-colors hover:bg-slate-50 focus-visible:bg-slate-50"
            >
              <Cpu size={16} className="mt-0.5 shrink-0 text-slate-500" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block break-words text-sm font-semibold text-slate-900">
                  {entry.manufacturer} {entry.model}
                </span>
                <span className="block break-words text-xs text-slate-600">
                  {entry.assetType} · {entry.specs}
                </span>
              </span>
            </button>
          ))
        )}
      </div>

    </div>
  );
}
