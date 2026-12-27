import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, MapPin, Plus, Search, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { getActiveOrganizationId } from '@/lib/api';
import {
  createAsset,
  createCustomer,
  createSite,
  listAssets,
  listCustomers,
  listSites,
  type Asset,
  type Customer,
  type Site,
} from '@/lib/operational-api';
import {
  formatEquipmentStatus,
  formatEquipmentSummary,
  formatSiteSummary,
} from '@/lib/work-area-taxonomy';
import { formatCoord, type SelectedPlace } from '@/lib/google-maps';
import { parseSitePin } from '@/lib/site-pin';
import { rememberCustomEquipmentEntry } from '@/lib/equipment-catalog';
import SitePinPicker from './SitePinPicker';
import EquipmentCatalogPicker from './EquipmentCatalogPicker';

type Kind = 'customer' | 'site' | 'asset';
type Resource = Customer | Site | Asset;

type Props = {
  kind: Kind;
  label: string;
  value: string;
  onChange: (id: string) => void;
  initial: readonly Resource[];
  required?: boolean;
  canSearch: boolean;
  canCreate?: boolean;
  siteId?: string;
  customerId?: string;
  searchOnly?: boolean;
  onCreated?: (record: Resource) => void;
};

function labelFor(row: Resource) {
  if ('asset_type' in row) {
    return formatEquipmentSummary(row);
  }
  return row.name;
}

function detailFor(row: Resource, sitesById: Map<string, Site>) {
  if ('asset_type' in row) {
    const siteName = row.site_id ? sitesById.get(row.site_id)?.name : undefined;
    return [siteName, formatEquipmentStatus(row.status)].filter(Boolean).join(' · ');
  }
  if ('address' in row) {
    return formatSiteSummary(row);
  }
  if ('email' in row) {
    return [row.phone, row.email].filter(Boolean).join(' · ');
  }
  return '';
}

function isPlaceholder(query: string): boolean {
  return query.trim().length > 0;
}

export default function ResourcePicker({
  kind,
  label,
  value,
  onChange,
  initial,
  required,
  canSearch,
  canCreate = false,
  siteId,
  customerId,
  searchOnly = false,
  onCreated,
}: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  const organization = useRef(getActiveOrganizationId());

  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [rows, setRows] = useState<Resource[]>([]);
  const [selected, setSelected] = useState<Resource | null>(null);
  const [createdLocally, setCreatedLocally] = useState<Resource[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const [selectedLoading, setSelectedLoading] = useState(false);
  const [selectedError, setSelectedError] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  // Inline create state: Location (Google Places + Map pin)
  const [newSiteName, setNewSiteName] = useState('');
  const autoSiteName = useRef('');
  const [newSiteAddress, setNewSiteAddress] = useState('');
  const [newSiteLat, setNewSiteLat] = useState('');
  const [newSiteLng, setNewSiteLng] = useState('');

  // Inline create state: Equipment (Solar catalog + custom)
  const [newAssetType, setNewAssetType] = useState('');
  const [newManufacturer, setNewManufacturer] = useState('');
  const [newModel, setNewModel] = useState('');
  const [newSerialNumber, setNewSerialNumber] = useState('');
  const [rememberCustomEquipment, setRememberCustomEquipment] = useState(true);
  const [catalogVersion, setCatalogVersion] = useState(0);

  // Inline create state: Customer
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerEmail, setNewCustomerEmail] = useState('');

  // Extra lookup for asset site labels
  const [siteIndex, setSiteIndex] = useState<Map<string, Site>>(new Map());

  const current = () => organization.current === getActiveOrganizationId();

  useEffect(() => {
    const reset = () => {
      dialog.current?.close();
      setChanged(true);
      setOpen(false);
      setCreating(false);
      setRows([]);
      setSelected(null);
      setCreatedLocally([]);
      setDraft('');
      setSearch('');
      setPage(1);
    };
    window.addEventListener('enerlectra:organization-changed', reset);
    return () => window.removeEventListener('enerlectra:organization-changed', reset);
  }, []);

  useEffect(() => {
    setSelected(null);
  }, [kind, siteId]);

  // Debounced live search-as-you-type when dialog is open in find mode
  useEffect(() => {
    if (!open || creating) return;
    const trimmed = draft.trim();
    if (trimmed === search) return;
    const timer = window.setTimeout(() => {
      setPage(1);
      setSearch(trimmed);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [draft, open, creating, search]);

  useEffect(() => {
    if (!canSearch) {
      dialog.current?.close();
      setOpen(false);
      setRows([]);
      setSelected(null);
      return;
    }
    if (!open || creating || !current()) return;
    let active = true;
    setLoading(true);
    setError('');
    void (async () => {
      if (kind === 'customer') {
        const r = await listCustomers({ search, page, pageSize: 20 });
        return { rows: r.customers, total: r.total };
      }
      if (kind === 'site') {
        const r = await listSites({ search, page, pageSize: 20 });
        return { rows: r.sites, total: r.total ?? r.sites.length };
      }
      const [assetsResult, sitesResult] = await Promise.all([
        listAssets({ search, page, pageSize: 20, siteId }),
        siteIndex.size === 0 ? listSites({ pageSize: 50 }).catch(() => null) : Promise.resolve(null),
      ]);
      if (sitesResult) {
        setSiteIndex(new Map(sitesResult.sites.map(item => [item.id, item])));
      }
      return { rows: assetsResult.assets, total: assetsResult.total ?? assetsResult.assets.length };
    })()
      .then(result => {
        if (active && current()) {
          setRows(result.rows);
          setTotal(result.total);
        }
      })
      .catch(() => {
        if (active && current()) {
          setRows([]);
          setError('The records could not be loaded. Try again.');
        }
      })
      .finally(() => {
        if (active && current()) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, creating, canSearch, kind, siteId, search, page, reload]);

  useEffect(() => {
    if (
      !value ||
      !canSearch ||
      initial.some(row => row.id === value) ||
      createdLocally.some(row => row.id === value) ||
      selected?.id === value ||
      !current()
    ) {
      return;
    }
    let active = true;
    setSelectedLoading(true);
    setSelectedError('');
    void (async () => {
      if (kind === 'customer') return (await listCustomers({ recordId: value, pageSize: 1 })).customers;
      if (kind === 'site') return (await listSites({ recordId: value, pageSize: 1 })).sites;
      return (await listAssets({ recordId: value, pageSize: 1, siteId })).assets;
    })()
      .then(result => {
        if (active && current()) {
          setSelected(result[0] ?? null);
          setSelectedLoading(false);
          setSelectedError(
            result.length ? '' : 'This record is no longer available. Choose another record or clear the selection.',
          );
        }
      })
      .catch(() => {
        if (active && current()) {
          setSelectedLoading(false);
          setSelectedError('The selected record could not be loaded. Use Find to choose it again.');
        }
      });
    return () => {
      active = false;
    };
  }, [value, kind, siteId, initial, createdLocally, selected?.id, canSearch]);

  const known =
    initial.find(row => row.id === value) ??
    createdLocally.find(row => row.id === value) ??
    (selected?.id === value ? selected : null);

  useEffect(() => {
    select.current?.setCustomValidity(value && !known ? 'Choose an available record before saving.' : '');
  }, [value, known]);

  const resetCreateForms = () => {
    setCreateError('');
    setNewSiteName('');
    autoSiteName.current = '';
    setNewSiteAddress('');
    setNewSiteLat('');
    setNewSiteLng('');
    setNewAssetType('');
    setNewManufacturer('');
    setNewModel('');
    setNewSerialNumber('');
    setNewCustomerName('');
    setNewCustomerPhone('');
    setNewCustomerEmail('');
  };

  const close = () => {
    setCreating(false);
    resetCreateForms();
    dialog.current?.close();
    setOpen(false);
    trigger.current?.focus();
  };

  const find = () => {
    if (!current() || !canSearch) return;
    setCreating(false);
    resetCreateForms();
    setLoading(true);
    setOpen(true);
    dialog.current?.showModal();
    window.requestAnimationFrame(() => searchInput.current?.focus());
  };

  const openInlineCreate = () => {
    resetCreateForms();
    if (kind === 'site' && isPlaceholder(draft)) {
      setNewSiteName(draft.trim());
    }
    if (kind === 'customer' && isPlaceholder(draft)) {
      setNewCustomerName(draft.trim());
    }
    setCreating(true);
  };

  const submitSearch = () => {
    setPage(1);
    setSearch(draft.trim());
    setReload(n => n + 1);
  };

  const applyPlace = (place: SelectedPlace) => {
    setNewSiteLat(formatCoord(place.latitude));
    setNewSiteLng(formatCoord(place.longitude));
    if (place.name && (!newSiteName.trim() || newSiteName === autoSiteName.current)) {
      autoSiteName.current = place.name;
      setNewSiteName(place.name);
    }
    if (place.address && !newSiteAddress.trim()) setNewSiteAddress(place.address);
  };

  const handleSaveInlineCreate = async () => {
    if (!current() || !canCreate || saveBusy) return;
    setCreateError('');

    if (kind === 'site') {
      if (!newSiteName.trim()) {
        setCreateError('Enter a location name or pick a place from the search above.');
        return;
      }
      setSaveBusy(true);
      try {
        const pin = parseSitePin(newSiteLat, newSiteLng);
        const result = await createSite({
          name: newSiteName.trim(),
          address: newSiteAddress.trim() || undefined,
          customerId: customerId || undefined,
          ...(pin ?? {}),
        });
        const record = result.site;
        setCreatedLocally(prev => [record, ...prev.filter(item => item.id !== record.id)]);
        setSelected(record);
        onChange(record.id);
        onCreated?.(record);
        toast.success('Location saved and selected.');
        close();
      } catch (err) {
        setCreateError(err instanceof Error ? err.message : 'Could not save location.');
      } finally {
        setSaveBusy(false);
      }
      return;
    }

    if (kind === 'asset') {
      if (!newAssetType.trim()) {
        setCreateError('Select equipment from the catalog or click "Can’t find it? Add custom" first.');
        return;
      }
      setSaveBusy(true);
      try {
        const result = await createAsset({
          assetType: newAssetType.trim(),
          manufacturer: newManufacturer.trim() || undefined,
          model: newModel.trim() || undefined,
          serialNumber: newSerialNumber.trim() || undefined,
          siteId: siteId || undefined,
          customerId: customerId || undefined,
        });
        if (rememberCustomEquipment) {
          rememberCustomEquipmentEntry(getActiveOrganizationId(), {
            assetType: newAssetType.trim(),
            manufacturer: newManufacturer.trim(),
            model: newModel.trim(),
          });
          setCatalogVersion(v => v + 1);
        }
        const record = result.asset;
        setCreatedLocally(prev => [record, ...prev.filter(item => item.id !== record.id)]);
        setSelected(record);
        onChange(record.id);
        onCreated?.(record);
        toast.success('Equipment registered and selected.');
        close();
      } catch (err) {
        setCreateError(err instanceof Error ? err.message : 'Could not register equipment.');
      } finally {
        setSaveBusy(false);
      }
      return;
    }

    if (kind === 'customer') {
      if (!newCustomerName.trim()) {
        setCreateError('Enter a customer or business name.');
        return;
      }
      setSaveBusy(true);
      try {
        const result = await createCustomer({
          name: newCustomerName.trim(),
          phone: newCustomerPhone.trim() || undefined,
          email: newCustomerEmail.trim() || undefined,
        });
        const record = result.customer;
        setCreatedLocally(prev => [record, ...prev.filter(item => item.id !== record.id)]);
        setSelected(record);
        onChange(record.id);
        onCreated?.(record);
        toast.success('Customer saved and selected.');
        close();
      } catch (err) {
        setCreateError(err instanceof Error ? err.message : 'Could not add customer.');
      } finally {
        setSaveBusy(false);
      }
    }
  };

  const initialRows =
    kind === 'asset' && siteId
      ? initial.filter(row => 'site_id' in row && row.site_id === siteId)
      : initial;
  const merged = [...createdLocally, ...(selected ? [selected] : []), ...initialRows];
  const options = merged.filter((row, index) => merged.findIndex(other => other.id === row.id) === index);

  const createCtaLabel =
    kind === 'site'
      ? 'Search map & add new location'
      : kind === 'asset'
        ? 'Register equipment from catalog'
        : 'Add a new customer';

  const searchPlaceholderText =
    kind === 'customer'
      ? 'Type a name, phone number or email…'
      : kind === 'site'
        ? 'Search saved locations by name or address…'
        : 'Search by equipment type, brand, model or serial…';

  if (changed || !current()) {
    return <p className="muted">Your workspace changed. Open this form in the selected business.</p>;
  }

  return (
    <div className={searchOnly ? 'resource-picker' : 'field-wrap resource-picker'}>
      {!searchOnly && (
        <label className="field-label" htmlFor={id}>
          {label}
          {required ? ' *' : ''}
        </label>
      )}
      <div className="resource-picker-control">
        {!searchOnly && (
          <select
            ref={select}
            id={id}
            className="field"
            value={value}
            required={required}
            onChange={e => onChange(e.target.value)}
          >
            <option value="">Choose {label.toLowerCase()}</option>
            {value && !known && (
              <option value={value} disabled>
                {selectedLoading ? 'Loading selected record…' : 'Selected record unavailable'}
              </option>
            )}
            {options.map(row => (
              <option key={row.id} value={row.id}>
                {labelFor(row)}
              </option>
            ))}
          </select>
        )}
        <button
          ref={trigger}
          type="button"
          className="button button-light"
          disabled={!canSearch}
          onClick={find}
          aria-label={(canCreate ? 'Find or add ' : 'Find ') + label.toLowerCase()}
        >
          <Search size={16} />{' '}
          {searchOnly ? 'Find ' + label.toLowerCase() : canCreate ? 'Find / Add' : 'Find'}
        </button>
      </div>
      {value && !known && selectedError && <small role="alert">{selectedError}</small>}
      {!canSearch && (
        <small className="muted">
          Access to these records is needed to search. Ask an administrator to review your access.
        </small>
      )}

      <dialog
        ref={dialog}
        className={`resource-picker-dialog ${creating ? 'max-w-2xl' : ''}`}
        aria-labelledby={id + '-heading'}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
        onClose={() => {
          setCreating(false);
          setOpen(false);
          trigger.current?.focus();
        }}
      >
        <div className="resource-picker-heading">
          <div className="flex items-center gap-2 min-w-0">
            {creating && (
              <button
                type="button"
                className="button button-light"
                onClick={() => {
                  setCreating(false);
                  resetCreateForms();
                }}
                aria-label="Back to search results"
              >
                <ArrowLeft size={16} /> Back
              </button>
            )}
            <h2 id={id + '-heading'}>
              {creating ? createCtaLabel : 'Find ' + label.toLowerCase()}
            </h2>
          </div>
          <button type="button" className="button button-light" onClick={close} aria-label="Close search">
            <X size={18} />
          </button>
        </div>

        {!creating ? (
          <>
            <label className="field-wrap">
              <span className="field-label">
                {kind === 'customer'
                  ? 'Search by name, phone or email'
                  : kind === 'site'
                    ? 'Search saved locations by name or address'
                    : 'Search registered equipment by type, maker, model or serial'}
              </span>
              <div className="resource-picker-control">
                <input
                  ref={searchInput}
                  className="field"
                  type="search"
                  maxLength={100}
                  value={draft}
                  placeholder={searchPlaceholderText}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      submitSearch();
                    }
                  }}
                />
                <button type="button" className="button button-dark" onClick={submitSearch}>
                  Search
                </button>
              </div>
            </label>

            {canCreate && (
              <div className="flex items-center justify-between gap-2 pt-2 border-b border-slate-200 pb-3">
                <span className="text-xs text-slate-600">
                  {kind === 'site'
                    ? 'Need a new place or Google Maps search?'
                    : kind === 'asset'
                      ? 'Equipment not registered yet?'
                      : 'New customer or enquiry?'}
                </span>
                <button type="button" className="button button-light" onClick={openInlineCreate}>
                  <Plus size={15} /> {createCtaLabel}
                </button>
              </div>
            )}

            <div className="resource-picker-results" aria-live="polite" aria-busy={loading}>
              {loading ? (
                <p role="status">Searching…</p>
              ) : error ? (
                <div role="alert">
                  <p>{error}</p>
                  <button type="button" className="button button-light" onClick={() => setReload(n => n + 1)}>
                    Try again
                  </button>
                </div>
              ) : rows.length === 0 ? (
                <div className="form-stack">
                  <p className="m-0">
                    {search
                      ? `No saved ${label.toLowerCase()} matched “${search}”.`
                      : `No saved ${label.toLowerCase()} yet.`}
                  </p>
                  {canCreate && (
                    <div>
                      <button type="button" className="button button-dark" onClick={openInlineCreate}>
                        <Plus size={15} /> {createCtaLabel}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <p className="muted">
                    {total} {total === 1 ? 'record' : 'records'} found
                  </p>
                  <ul>
                    {rows.map(row => {
                      const detail = detailFor(row, siteIndex);
                      return (
                        <li key={row.id}>
                          <button
                            type="button"
                            onClick={() => {
                              if (!current()) return;
                              setSelected(row);
                              onChange(row.id);
                              close();
                            }}
                          >
                            <strong>{labelFor(row)}</strong>
                            {detail && <small>{detail}</small>}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>

            <div className="resource-picker-pages">
              <button
                type="button"
                className="button button-light"
                disabled={loading || page === 1}
                onClick={() => setPage(p => p - 1)}
              >
                Previous
              </button>
              <span>Page {page}</span>
              <button
                type="button"
                className="button button-light"
                disabled={loading || !!error || page * 20 >= total}
                onClick={() => setPage(p => p + 1)}
              >
                Next
              </button>
            </div>
          </>
        ) : (
          <div className="form-stack overflow-y-auto py-1">
            {kind === 'site' && (
              <>
                <SitePinPicker
                  latitude={newSiteLat}
                  longitude={newSiteLng}
                  onLatitude={setNewSiteLat}
                  onLongitude={setNewSiteLng}
                  onPin={(lat, lng) => {
                    setNewSiteLat(lat);
                    setNewSiteLng(lng);
                  }}
                  onPlaceDetails={applyPlace}
                  onPlaceText={text => {
                    // Use the place they typed as the name until they write a name of their own.
                    if (!newSiteName.trim() || newSiteName === autoSiteName.current) {
                      autoSiteName.current = text.trim();
                      setNewSiteName(text.trim());
                    }
                  }}
                />
                <label className="field-wrap">
                  <span className="field-label">Location name *</span>
                  <input
                    className="field"
                    value={newSiteName}
                    onChange={e => setNewSiteName(e.target.value)}
                    placeholder="e.g. Kabulonga Clinic, Main Depot, or Customer home"
                  />
                </label>
                <label className="field-wrap">
                  <span className="field-label">Address or landmark</span>
                  <input
                    className="field"
                    value={newSiteAddress}
                    onChange={e => setNewSiteAddress(e.target.value)}
                    placeholder="Auto-filled when you pick a place, or describe it"
                  />
                </label>
              </>
            )}

            {kind === 'asset' && (
              <>
                <EquipmentCatalogPicker
                  assetType={newAssetType}
                  manufacturer={newManufacturer}
                  model={newModel}
                  organizationId={getActiveOrganizationId()}
                  rememberCustom={rememberCustomEquipment}
                  onRememberCustomChange={setRememberCustomEquipment}
                  catalogVersion={catalogVersion}
                  onChange={next => {
                    setCreateError('');
                    setNewAssetType(next.assetType);
                    setNewManufacturer(next.manufacturer);
                    setNewModel(next.model);
                  }}
                />
                <label className="field-wrap">
                  <span className="field-label">Serial number (optional)</span>
                  <input
                    className="field"
                    value={newSerialNumber}
                    onChange={e => setNewSerialNumber(e.target.value)}
                    placeholder="e.g. from the unit sticker or barcode"
                  />
                </label>
                {siteId && (
                  <p className="muted m-0 flex items-center gap-1.5">
                    <MapPin size={14} /> Will be linked to the selected location automatically.
                  </p>
                )}
              </>
            )}

            {kind === 'customer' && (
              <>
                <label className="field-wrap">
                  <span className="field-label">Customer or business name *</span>
                  <input
                    className="field"
                    value={newCustomerName}
                    onChange={e => setNewCustomerName(e.target.value)}
                    placeholder="e.g. Chanda Mwale or Green Valley Lodge"
                  />
                </label>
                <div className="two-fields">
                  <label className="field-wrap">
                    <span className="field-label">Phone (optional)</span>
                    <input
                      className="field"
                      value={newCustomerPhone}
                      onChange={e => setNewCustomerPhone(e.target.value)}
                      placeholder="+260 97..."
                    />
                  </label>
                  <label className="field-wrap">
                    <span className="field-label">Email (optional)</span>
                    <input
                      className="field"
                      type="email"
                      value={newCustomerEmail}
                      onChange={e => setNewCustomerEmail(e.target.value)}
                      placeholder="name@example.com"
                    />
                  </label>
                </div>
              </>
            )}

            {createError && (
              <small role="alert" className="text-amber-800">
                {createError}
              </small>
            )}

            <div className="button-row pt-2">
              <button
                type="button"
                className="button button-dark"
                disabled={saveBusy}
                onClick={() => void handleSaveInlineCreate()}
              >
                {saveBusy
                  ? 'Saving…'
                  : kind === 'site'
                    ? 'Save & select location'
                    : kind === 'asset'
                      ? 'Save & select equipment'
                      : 'Save & select customer'}
              </button>
              <button
                type="button"
                className="button button-light"
                disabled={saveBusy}
                onClick={() => {
                  setCreating(false);
                  resetCreateForms();
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
