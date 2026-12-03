import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GENERIC_CATALOG, catalogEntry, catalogKey, parseIconRef } from '@opsdraw/core';
import { Icon, UiIcon, usePacksVersion } from './Icon';
import { installedPacks, searchIcons } from './icons';
import { DRAG_MIME, type PaletteItem } from './Canvas';

interface Props {
  /** Called on click: the app adds the tile's node, or gives the selected node its icon. */
  onPick(item: PaletteItem): void;
  /** A node is selected, so clicking an icon changes its icon instead of adding a node. */
  reicons: boolean;
}

/** "square-function" -> "Square function": the name of icons outside the curated set. */
export const humanize = (ref: string) => {
  const s = parseIconRef(ref).name.replace(/[-_]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

function Tile({
  item,
  title,
  adds,
  onClick,
}: {
  item: PaletteItem;
  title: string;
  /** A click adds the node (shown with a "+" on hover), rather than changing an icon. */
  adds: boolean;
  onClick(): void;
}) {
  return (
    <button
      className={adds ? 'tile tile-adds' : 'tile'}
      title={title}
      draggable
      onClick={onClick}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_MIME, JSON.stringify(item));
        e.dataTransfer.effectAllowed = 'copy';
      }}
    >
      {item.kind === 'junction' ? (
        <span className="tile-junction" />
      ) : item.kind === 'group' ? (
        <span className="tile-group" />
      ) : (
        <Icon refName={item.icon} size={28} />
      )}
      <span className="tile-label">{title}</span>
      {adds && (
        <span className="tile-plus" aria-hidden="true">
          <UiIcon name="plus" size={12} />
        </span>
      )}
    </button>
  );
}

/** Curated icons have a translated name ("Firewall"); others are named after the icon. */
export function useIconTitle() {
  const { t } = useTranslation();
  return useCallback(
    (ref: string) => {
      const entry = catalogEntry(ref);
      return entry ? t(`icons.${catalogKey(ref)}`, { defaultValue: entry.title }) : humanize(ref);
    },
    [t],
  );
}

export function Palette({ onPick, reicons }: Props) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  usePacksVersion();
  const titleOf = useIconTitle();
  const hits = useMemo(() => searchIcons(query, 60, titleOf), [query, titleOf]);
  const packs = installedPacks();

  const tileFor = (ref: string) => {
    const item: PaletteItem = { kind: 'service', icon: ref, label: titleOf(ref) };
    return (
      <Tile key={ref} item={item} title={item.label} adds={!reicons} onClick={() => onPick(item)} />
    );
  };
  const group: PaletteItem = { kind: 'group', label: t('palette.group'), icon: 'cloud' };
  const junction: PaletteItem = { kind: 'junction', label: '' };

  return (
    <aside className="palette">
      <input
        type="search"
        className="palette-search"
        placeholder={t('palette.search')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <p className="muted small">{t('palette.hint')}</p>
      {query ? (
        <section>
          <h3>{t('palette.categories.results')}</h3>
          {hits.length ? (
            <div className="tiles">{hits.map((h) => tileFor(h.ref))}</div>
          ) : (
            <p className="muted">{t('palette.noResults')}</p>
          )}
        </section>
      ) : (
        <>
          <section>
            <h3>{t('palette.shapes')}</h3>
            <div className="tiles">
              <Tile item={group} title={group.label} adds onClick={() => onPick(group)} />
              <Tile
                item={junction}
                title={t('palette.junction')}
                adds
                onClick={() => onPick(junction)}
              />
            </div>
          </section>
          {GENERIC_CATALOG.map((cat) => (
            <section key={cat.id}>
              <h3>{t(`palette.categories.${cat.id}` as 'palette.categories.compute')}</h3>
              <div className="tiles">{cat.icons.map((i) => tileFor(i.ref))}</div>
            </section>
          ))}
          {packs.map((p) => (
            <section key={p.prefix}>
              <h3 dir="auto">
                {p.prefix}: <span className="muted">{p.name}</span>
              </h3>
              <div className="tiles">
                {Object.keys(p.icons)
                  .slice(0, 48)
                  .map((name) => tileFor(`${p.prefix}:${name}`))}
              </div>
            </section>
          ))}
        </>
      )}
    </aside>
  );
}
