import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ArrowDownNarrowWide, ArrowUpNarrowWide, Check, LayoutGrid, List } from 'lucide-react';

import { AssetIcon, SelectField } from '../common/controls';
import { matchesSearch } from '../common/searchText';
import { Button } from '../primitives/Button';
import { SearchField } from '../primitives/Input';
import { ToggleGroup } from '../primitives/ToggleGroup';
import { preloadIntent, type PreloadIntent } from '../../hooks/useIntentPreload';
import type { Grade, PaintkitEntry, TextureDirectory } from '../../data/types';
import { paintkitDefindex } from '../../protodefs/types';
import { useTextureDirectory } from '../../hooks/useTextureDirectory';
import { useOperationTemplates } from '../../hooks/useOperationTemplates';
import { PaintkitDetailsButton } from './PaintkitDetailsButton';
import { stepGridVertical } from './gridNavigation';
import { operationFilterKits } from './operationFilter';
import { useSettings } from '../../settings';
import { matchesMobileLayout } from '../../device';
import { cn } from '../primitives/cn';
import { SECTION_TITLE } from '../primitives/textStyles';

interface CollectionRow {
  name: string;
  count: number;
  minId: number;
}

type Group = readonly [string, PaintkitEntry[]];
type CatalogView = 'grid' | 'list';

const VIEW_STORAGE_KEY = 'warpaint-viewer:catalog-view';

// Without a stored choice, mobile starts on the denser grid.
function loadStoredView(): CatalogView {
  const fallback = matchesMobileLayout() ? 'grid' : 'list';
  try {
    const stored = localStorage.getItem(VIEW_STORAGE_KEY);
    return stored === 'grid' || stored === 'list' ? stored : fallback;
  } catch {
    return fallback;
  }
}

// Highest grade first; unknown grade sorts last. Ties broken by name.
const GRADE_RANK: Record<Grade, number> = {
  elite: 6,
  assassin: 5,
  commando: 4,
  mercenary: 3,
  freelance: 2,
  civilian: 1,
};

function byGradeThenName(a: PaintkitEntry, b: PaintkitEntry): number {
  const rankDiff = (b.grade ? GRADE_RANK[b.grade] : 0) - (a.grade ? GRADE_RANK[a.grade] : 0);
  return rankDiff !== 0 ? rankDiff : a.name.localeCompare(b.name);
}

// Fixed strings: selection and grade come from data attributes, so a row computes no classes.
const ROW = 'grade-tint my-px mr-1.25 scroll-mt-9 flex w-[calc(100%-5px)] cursor-pointer items-center gap-2.5 border-0 bg-transparent py-1.25 pl-3.75 text-left transition-fast focus-ring hover:bg-panel-2 focus-visible:-outline-offset-2 data-selected:bg-accent-soft data-selected:font-semibold data-selected:shadow-[inset_2px_0_0_var(--accent)]';
// Leaves room for the details button over the row's right end.
const ROW_WITH_DETAILS = `${ROW} pr-9.5`;
const ROW_PLAIN = `${ROW} pr-2.5`;

const CatalogItem = memo(function CatalogItem({
  view,
  kit,
  selected,
  icon,
  prioritizeIcon,
  onSelect,
  onPreload,
  showDetails,
  directory,
  paintkits,
}: {
  view: CatalogView;
  kit: PaintkitEntry;
  selected: boolean;
  icon: string | undefined;
  prioritizeIcon: boolean;
  onSelect: (id: number) => void;
  onPreload: PreloadIntent;
  showDetails: boolean;
  directory: TextureDirectory | null;
  paintkits: readonly PaintkitEntry[];
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const isTile = view === 'grid';
  const iconImage = (
    <AssetIcon
      src={icon}
      size={isTile ? 44 : 42}
      loading={prioritizeIcon ? 'eager' : 'lazy'}
      fetchPriority={prioritizeIcon ? 'high' : 'auto'}
    />
  );
  const buttonProps = {
    type: 'button',
    'data-kit-id': kit.id,
    'data-selected': selected || undefined,
    'data-grade': kit.grade,
    ...preloadIntent(`kit:${kit.id}`, onPreload),
    onClick: () => onSelect(kit.id),
  } as const;
  const button = isTile ? (
    <button
      {...buttonProps}
      data-slot="catalog-tile"
      className="grade-tint relative flex h-full w-full cursor-pointer flex-col items-center justify-start gap-1 rounded-sm border-2 border-(--item-grade-border) bg-panel-2 px-1 pt-1.5 pb-1.25 [transition:var(--transition-fast),outline-color_140ms_ease] focus-ring scroll-mt-9 hover:border-strong data-selected:bg-accent-soft data-selected:shadow-[inset_0_0_0_1px_var(--accent)]"
      title={showDetails ? `${kit.name} (#${paintkitDefindex(kit.id)})` : kit.name}
      aria-label={kit.name}
    >
      {iconImage}
      <span className="line-clamp-2 w-full text-center text-10 leading-tight text-(--item-grade-text) in-data-selected:font-semibold in-data-selected:text-text">
        {kit.name}
      </span>
      {/* A corner mark, since the border belongs to the rarity and blue rarities would hide an accent outline. */}
      {selected && (
        <span className="absolute top-0 right-0 grid size-4 place-items-center rounded-bl-sm bg-accent text-accent-text" data-slot="catalog-tile-selected" aria-hidden="true">
          <Check size={12} strokeWidth={3} />
        </span>
      )}
    </button>
  ) : (
    <button {...buttonProps} data-slot="catalog-row" className={showDetails ? ROW_WITH_DETAILS : ROW_PLAIN}>
      <span className="flex size-10.5 flex-none items-center justify-center overflow-hidden rounded-sm bg-panel-2">
        {iconImage}
      </span>
      <span className="truncate text-(--item-grade-text) in-data-selected:text-text">{kit.name}</span>
    </button>
  );
  if (!showDetails) return button;
  // The details button is a sibling (buttons cannot nest). It mounts only for the selected,
  // hovered, or focused paint, since a popover on every row made remounting about four times slower.
  // It stays while its card is open, since the card sits outside the row.
  return (
    <div
      className="relative"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {button}
      {(selected || hovered || focused || detailsOpen) && (
        <PaintkitDetailsButton
          kit={kit}
          directory={directory}
          paintkits={paintkits}
          onSelectKit={onSelect}
          side="right"
          className={isTile ? 'absolute top-1 left-1 bg-panel/85' : 'absolute top-1/2 right-3.25 -translate-y-1/2'}
          onOpenChange={setDetailsOpen}
        />
      )}
    </div>
  );
});

// Reads the rendered CSS grid track count so ArrowUp/ArrowDown stay accurate even when the
// first group has fewer tiles than a full row.
function countGridColumns(container: Element | null): number {
  const grid = container?.querySelector('[data-slot="catalog-tile-grid"]');
  return grid ? window.getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1;
}

// Left panel: a search field and a collection dropdown filter a grouped list.
// Collections and paints share one oldest/newest toggle, proxied by the minimum
// paintkit id, which tracks release order. A filter searches all names, ignoring the collection.
export const WarpaintList = memo(function WarpaintList({
  paintkits,
  selectedId,
  onSelect,
  onPreload,
  collectionIcons,
  paintIcons,
  visibilityTrackedKitIds,
  onVisibleKitIdsChange,
}: {
  paintkits: PaintkitEntry[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onPreload: PreloadIntent;
  collectionIcons: Record<string, string>;
  paintIcons: Record<number, string>;
  /** Restricts visibility observation to entries with deferred work. */
  visibilityTrackedKitIds: readonly number[];
  /** Reports catalog entries intersecting the scroll viewport for deferred work. */
  onVisibleKitIdsChange: (ids: readonly number[]) => void;
}) {
  const [filter, setFilter] = useState('');
  const [reversed, setReversed] = useState(() => {
    // Newest first by default. ?sortdesc=0 forces oldest first.
    const param = new URLSearchParams(window.location.search).get('sortdesc');
    return param === null ? true : param === '1';
  });
  const [activeCollection, setActiveCollection] = useState<string | null>(null);
  const [view, setView] = useState<CatalogView>(loadStoredView);
  const showDetails = useSettings((s) => s.showPaintkitDetails);
  const directory = useTextureDirectory();
  const containerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);

  // Saved only on an explicit toggle, so the layout-dependent default is never stored.
  const chooseView = (next: CatalogView) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Storage can be unavailable; the toggle still works for this session.
    }
  };

  const collections = useMemo<CollectionRow[]>(() => {
    const byName = new Map<string, CollectionRow>();
    for (const p of paintkits) {
      const name = p.collection ?? 'Uncategorized';
      const row = byName.get(name);
      if (row) {
        row.count += 1;
        row.minId = Math.min(row.minId, p.id);
      } else {
        byName.set(name, { name, count: 1, minId: p.id });
      }
    }
    const list = [...byName.values()].sort((a, b) => a.minId - b.minId);
    return reversed ? list.reverse() : list;
  }, [paintkits, reversed]);

  const collectionOptions = [
    { value: '', label: 'All Collections' },
    ...collections.map((c) => ({ value: c.name, label: `${c.name} (${c.count})` })),
  ];

  const q = filter.trim().toLowerCase();
  const isFiltering = q.length > 0;
  // ID and op: matching sit behind the Settings toggle. "400" or "#400" matches that
  // paint kit ID exactly; a prefix match would turn "4" into dozens of paints.
  const advancedSearch = useSettings((s) => s.advancedCatalogSearch);
  const idQuery = advancedSearch && /^#?\d+$/.test(q) ? Number(q.replace('#', '')) : null;
  // "op:ao" lists the stock paints using an operation named "ao". The operation
  // data loads only once such a query is typed; until it arrives, no paints match.
  const opQuery = advancedSearch && q.startsWith('op:') ? q.slice(3) : null;
  const operationData = useOperationTemplates(opQuery !== null);
  const operationKits = useMemo(
    () => (opQuery !== null && operationData ? operationFilterKits(paintkits, operationData, opQuery) : []),
    [opQuery, operationData, paintkits],
  );
  // Group headers are needed unless a single collection is selected.
  const showGroupHeaders = isFiltering || activeCollection === null;
  // Lazy loading deferred a newly opened collection's few thumbnails for seconds, so a
  // single collection loads its icons eagerly. The full catalog stays lazy.
  const prioritizePaintIcons = activeCollection !== null && !isFiltering;

  const groups = useMemo<Group[]>(() => {
    const source = opQuery !== null
      ? operationKits
      : isFiltering
        ? paintkits.filter(
            (p) =>
              paintkitDefindex(p.id) === idQuery
              || matchesSearch(p.name, q)
              || matchesSearch(p.collection ?? 'Uncategorized', q),
          )
        : activeCollection
          ? paintkits.filter((p) => (p.collection ?? 'Uncategorized') === activeCollection)
          : paintkits;

    const byCollection = new Map<string, PaintkitEntry[]>();
    for (const p of source) {
      const key = p.collection ?? 'Uncategorized';
      const arr = byCollection.get(key) ?? [];
      arr.push(p);
      byCollection.set(key, arr);
    }
    for (const arr of byCollection.values()) arr.sort(byGradeThenName);
    // Walking `collections` keeps the groups in its direction order.
    return collections.flatMap((collection): Group[] => {
      const kits = byCollection.get(collection.name);
      return kits ? [[collection.name, kits]] : [];
    });
  }, [paintkits, q, idQuery, isFiltering, activeCollection, collections, opQuery, operationKits]);

  useEffect(() => {
    if (visibilityTrackedKitIds.length === 0) {
      onVisibleKitIdsChange([]);
      return;
    }
    const container = containerRef.current;
    const viewport = scrollerRef.current;
    if (!container || !viewport) return;

    const tracked = new Set(visibilityTrackedKitIds);
    const visible = new Set<number>();
    const publish = () => {
      onVisibleKitIdsChange([...visible].sort((a, b) => a - b));
    };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = Number((entry.target as HTMLElement).dataset.kitId);
        if (entry.isIntersecting && entry.intersectionRatio > 0) visible.add(id);
        else visible.delete(id);
      }
      publish();
    }, { root: viewport });

    for (const node of container.querySelectorAll<HTMLElement>('[data-kit-id]')) {
      const id = Number(node.dataset.kitId);
      if (tracked.has(id)) observer.observe(node);
    }
    return () => observer.disconnect();
  }, [groups, onVisibleKitIdsChange, view, visibilityTrackedKitIds]);

  // Keyboard navigation order; matches the rendered group order in both layouts.
  const flatKits = useMemo(() => groups.flatMap(([, kits]) => kits), [groups]);

  const clearFilters = () => {
    setFilter('');
    setActiveCollection(null);
  };

  // Reveals a newly selected kit, from any source, by clearing a filter that hides it.
  // Only a change of selection does this, so filtering the current kit out of view is left alone.
  const [revealedId, setRevealedId] = useState(selectedId);
  if (selectedId !== revealedId) {
    setRevealedId(selectedId);
    if (selectedId !== null && !flatKits.some((kit) => kit.id === selectedId)) clearFilters();
  }
  useEffect(() => {
    if (selectedId === null) return;
    containerRef.current?.querySelector<HTMLElement>(`[data-kit-id="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedId, view]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Leave typing in the search field and the collection select alone. Keys pressed in a popup also bubble here through React.
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target) || target.closest('input, [data-slot="select-trigger"]')) return;
    if (flatKits.length === 0) return;

    const navKeys = view === 'grid'
      ? ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
      : ['ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!navKeys.includes(event.key)) return;
    event.preventDefault();

    if (view === 'grid' && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const columns = countGridColumns(containerRef.current);
      const nextId = stepGridVertical(groups, selectedId, columns, event.key === 'ArrowDown' ? 'down' : 'up');
      if (nextId !== null) onSelect(nextId);
      return;
    }

    // -1 when the selected paint is filtered out, so any step lands on the first paint.
    const currentIndex = flatKits.findIndex((k) => k.id === selectedId);
    const last = flatKits.length - 1;
    let nextIndex = 0;
    if (event.key === 'End') nextIndex = last;
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = Math.min(currentIndex + 1, last);
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = Math.max(currentIndex - 1, 0);
    onSelect(flatKits[nextIndex].id);
  };

  const renderItem = (kit: PaintkitEntry) => (
    <CatalogItem
      key={kit.id}
      view={view}
      kit={kit}
      selected={kit.id === selectedId}
      icon={paintIcons[kit.id]}
      prioritizeIcon={prioritizePaintIcons}
      onSelect={onSelect}
      onPreload={onPreload}
      showDetails={showDetails}
      directory={directory}
      paintkits={paintkits}
    />
  );

  return (
    <div className="flex min-h-0 w-full min-w-85 flex-col mobile:min-w-0" data-slot="catalog" ref={containerRef} onKeyDown={handleKeyDown}>
      <div className="border-b border-border px-3 pt-3 pb-2.5">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="m-0 text-14">Warpaints</h2>
          <div className="flex items-center gap-2">
            <ToggleGroup
              label="Catalog view"
              size="icon"
              value={view}
              onChange={chooseView}
              options={[
                { value: 'list', label: <List size={14} />, title: 'List view', ariaLabel: 'List view' },
                { value: 'grid', label: <LayoutGrid size={14} />, title: 'Grid view', ariaLabel: 'Grid view' },
              ]}
            />
            <Button
              data-slot="catalog-order"
              className="text-11 active:bg-border"
              title={reversed ? 'Newest first (click for oldest first)' : 'Oldest first (click for newest first)'}
              onClick={() => setReversed((r) => !r)}
            >
              {reversed ? <ArrowUpNarrowWide size={14} /> : <ArrowDownNarrowWide size={14} />}
              {/* Both words share one cell, so that the button keeps the wider one's width. */}
              <span className="inline-grid text-left [&>*]:[grid-area:1/1]">
                <span className={reversed ? undefined : 'invisible'}>Newest</span>
                <span className={reversed ? 'invisible' : undefined}>Oldest</span>
              </span>
            </Button>
          </div>
        </div>
        <SearchField
          value={filter}
          onChange={setFilter}
          placeholder={advancedSearch ? 'Filter by name, collection, ID, or op:name...' : 'Filter by name or collection...'}
        />
        <div className="mt-2" data-slot="catalog-collection-filter">
          <SelectField
            value={activeCollection ?? ''}
            onChange={(v) => setActiveCollection(v === '' ? null : v)}
            options={collectionOptions}
          />
        </div>
      </div>

      {/* The gutter stays reserved, so rows and sticky headers stay clear of the scrollbar. */}
      <div
        ref={scrollerRef}
        data-slot="catalog-scroller"
        className="scrollbar-slim min-h-0 flex-1 overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] focus-ring focus-visible:-outline-offset-2 mobile:overscroll-contain"
        tabIndex={0}
      >
        {groups.length === 0 && (
          <div className="flex flex-col items-center gap-2.5 px-3 py-6 text-center text-dim">
            <p className="m-0">No matches</p>
            <Button className="px-2.5 active:bg-border" onClick={clearFilters}>
              Clear Filters
            </Button>
          </div>
        )}
        {groups.map(([collection, kits]) => (
          <div className="py-1.5" data-slot="catalog-group" key={collection}>
            {showGroupHeaders && (
              <div className="sticky top-0 z-1 flex w-full items-center gap-2 border-b border-border bg-panel py-1.75 pr-3 pl-2 text-10 text-dim">
                <AssetIcon src={collectionIcons[collection]} size={24} />
                <span className={cn('truncate', SECTION_TITLE)}>{collection}</span>
                <span className="ml-auto flex-none tabular-nums opacity-80">{kits.length}</span>
              </div>
            )}
            {view === 'grid' ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-1.5 pt-1.5 pr-3 pb-2 pl-2 touch:grid-cols-[repeat(auto-fill,minmax(84px,1fr))]" data-slot="catalog-tile-grid">
                {kits.map(renderItem)}
              </div>
            ) : kits.map(renderItem)}
          </div>
        ))}
      </div>
    </div>
  );
});
