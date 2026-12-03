import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UiIcon } from './Icon';

export type MenuEntry =
  | {
      type?: 'item';
      id: string;
      label: string;
      icon?: string;
      /** Shown on the right, e.g. "Ctrl+S". */
      shortcut?: string;
      disabled?: boolean;
      onSelect(): void;
    }
  | {
      type: 'checkbox';
      id: string;
      label: string;
      checked: boolean;
      /** Longer explanation, shown as a tooltip. */
      hint?: string;
      shortcut?: string;
      onSelect(): void;
    }
  | {
      type: 'radio';
      id: string;
      label: string;
      icon?: string;
      /** A CSS color shown as a swatch in place of an icon. */
      swatch?: { fill: string; stroke: string };
      checked: boolean;
      onSelect(): void;
    }
  | {
      /** Opens a nested menu (Arrow Right, Enter, Space, a click or hovering it). */
      type: 'submenu';
      id: string;
      label: string;
      icon?: string;
      disabled?: boolean;
      entries: MenuEntry[];
    }
  | { type: 'separator'; id: string };

type Focusable = Exclude<MenuEntry, { type: 'separator' }>;

interface ListProps {
  entries: MenuEntry[];
  id?: string;
  className: string;
  style?: React.CSSProperties;
  labelledBy?: string;
  label?: string;
  /** Which item has focus when the menu opens. */
  start: 'first' | 'last';
  /** False for a submenu opened by hovering: focus stays on its parent item until the pointer comes. */
  autoFocus?: boolean;
  /** Closes the whole menu. `refocus`: give focus back to where the menu was opened from. */
  onClose(refocus: boolean): void;
  /** Set on submenus: Escape or the back arrow closes just this one. */
  onBack?(): void;
  menuRef?: React.Ref<HTMLDivElement>;
}

/**
 * The list of a menu (WAI-ARIA APG menu pattern): arrows, Home and End move between items, a
 * letter jumps to the next item starting with it, Enter or Space runs one, Escape closes the menu
 * and Tab leaves it. A submenu opens with the forward arrow (Arrow Right, or Left in RTL), Enter,
 * Space, a click or hovering its item, and closes with the back arrow or Escape.
 */
function MenuList({
  entries,
  id,
  className,
  style,
  labelledBy,
  label,
  start,
  autoFocus = true,
  onClose,
  onBack,
  menuRef,
}: ListProps) {
  const items = entries.filter((e): e is Focusable => e.type !== 'separator');
  const enabled = (i: number) => !(items[i] && 'disabled' in items[i] && items[i].disabled);
  const step = (from: number, delta: number) => {
    for (let n = 1; n <= items.length; n++) {
      const i = (from + delta * n + items.length * n) % items.length;
      if (enabled(i)) return i;
    }
    return from;
  };
  const [active, setActive] = useState(() =>
    start === 'first' ? step(-1, 1) : step(items.length, -1),
  );
  /** The open submenu: its item's index, and whether it took the focus (keyboard or click). */
  const [sub, setSub] = useState<{ index: number; focus: boolean; key: number } | null>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const focusable = useRef(autoFocus);
  const subId = useId();

  // Focus follows the active item, except while a submenu holds it.
  useEffect(() => {
    if (sub?.focus) return;
    if (focusable.current) itemRefs.current[active]?.focus();
  }, [active, sub]);

  const openSub = (index: number, focus: boolean) =>
    setSub((s) =>
      s?.index === index && s.focus === focus
        ? s
        : { index, focus, key: (s?.key ?? 0) + (focus && !s?.focus ? 1 : 0) },
    );

  const activate = (entry: Focusable, index: number) => {
    if ('disabled' in entry && entry.disabled) return;
    if (entry.type === 'submenu') {
      openSub(index, true);
      return;
    }
    // Check boxes stay open so several can be toggled; everything else closes first, so focus is
    // back where the menu came from before the action runs (it may open a file picker or a dialog).
    if (entry.type !== 'checkbox') onClose(true);
    entry.onSelect();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const k = e.key;
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
    const back = rtl ? 'ArrowRight' : 'ArrowLeft';
    focusable.current = true;
    if (k === 'ArrowDown') setActive((i) => step(i, 1));
    else if (k === 'ArrowUp') setActive((i) => step(i, -1));
    else if (k === 'Home') setActive(step(-1, 1));
    else if (k === 'End') setActive(step(items.length, -1));
    else if (k === 'Escape') {
      if (onBack) onBack();
      else onClose(true);
    } else if (k === back && onBack) onBack();
    else if (k === forward && items[active]?.type === 'submenu') {
      if (enabled(active)) openSub(active, true);
    } else if (k === 'Tab') {
      onClose(false);
      return; // Let focus move on naturally.
    } else if (k === 'Enter' || k === ' ') {
      const entry = items[active];
      if (entry) activate(entry, active);
    } else if (k.length === 1 && /\S/.test(k) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ch = k.toLowerCase();
      for (let n = 1; n <= items.length; n++) {
        const i = (active + n) % items.length;
        if (enabled(i) && items[i]!.label.toLowerCase().startsWith(ch)) {
          setActive(i);
          break;
        }
      }
    } else if (k === back || k === forward) {
      // Nothing to open or go back to; keep the arrow from reaching the page.
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  let index = -1;
  return (
    <div
      ref={menuRef}
      id={id}
      role="menu"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
      className={className}
      style={style}
      onKeyDown={onKeyDown}
    >
      {entries.map((entry) => {
        if (entry.type === 'separator')
          return <div key={entry.id} role="separator" className="menu-separator" />;
        const i = ++index;
        const checkable = entry.type === 'checkbox' || entry.type === 'radio';
        const disabled = 'disabled' in entry && entry.disabled;
        const isSub = entry.type === 'submenu';
        const subOpen = isSub && sub?.index === i;
        return (
          <Fragment key={entry.id}>
            <div
              ref={(el) => {
                itemRefs.current[i] = el;
              }}
              role={
                entry.type === 'checkbox'
                  ? 'menuitemcheckbox'
                  : entry.type === 'radio'
                    ? 'menuitemradio'
                    : 'menuitem'
              }
              aria-checked={checkable ? entry.checked : undefined}
              aria-disabled={disabled || undefined}
              aria-haspopup={isSub ? 'menu' : undefined}
              aria-expanded={isSub ? subOpen : undefined}
              aria-controls={subOpen ? `${subId}-${i}` : undefined}
              id={isSub ? `${subId}-item-${i}` : undefined}
              title={entry.type === 'checkbox' ? entry.hint : undefined}
              tabIndex={i === active ? 0 : -1}
              className={`menu-item${subOpen ? ' menu-item-open' : ''}`}
              onClick={() => activate(entry, i)}
              onPointerMove={(e) => {
                if (e.pointerType === 'touch' || !enabled(i)) return;
                focusable.current = true;
                if (i !== active) setActive(i);
                if (isSub) {
                  if (!subOpen) openSub(i, false);
                } else {
                  if (sub) setSub(null);
                  if (document.activeElement !== e.currentTarget) e.currentTarget.focus();
                }
              }}
            >
              <span className="menu-item-icon" aria-hidden="true">
                {entry.type === 'radio' && entry.swatch ? (
                  <span
                    className="menu-swatch"
                    style={{ background: entry.swatch.fill, borderColor: entry.swatch.stroke }}
                  />
                ) : 'icon' in entry && entry.icon ? (
                  <UiIcon name={entry.icon} />
                ) : (
                  checkable && entry.checked && <UiIcon name="check" />
                )}
              </span>
              <span className="menu-item-label">{entry.label}</span>
              {entry.type === 'radio' && (entry.icon || entry.swatch) && (
                <span className="menu-item-check" aria-hidden="true">
                  {entry.checked && <UiIcon name="check" />}
                </span>
              )}
              {isSub && (
                <span className="menu-item-chevron flip-rtl" aria-hidden="true">
                  <UiIcon name="chevron-right" />
                </span>
              )}
              {entry.type !== 'radio' && !isSub && entry.shortcut && (
                <kbd className="menu-item-shortcut" dir="ltr">
                  {entry.shortcut}
                </kbd>
              )}
            </div>
            {subOpen && (
              <SubMenu
                key={sub.key}
                id={`${subId}-${i}`}
                labelledBy={`${subId}-item-${i}`}
                top={itemRefs.current[i]?.offsetTop ?? 0}
                entries={entry.entries}
                autoFocus={sub.focus}
                onClose={onClose}
                onBack={() => {
                  focusable.current = true;
                  setSub(null);
                }}
              />
            )}
          </Fragment>
        );
      })}
    </div>
  );
}

/** A nested menu beside its item, moved back into the window when it would stick out. */
function SubMenu({
  top,
  ...props
}: {
  id: string;
  labelledBy: string;
  /** Offset of its item in the parent menu. */
  top: number;
  entries: MenuEntry[];
  autoFocus: boolean;
  onClose(refocus: boolean): void;
  onBack(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ flip: boolean; shift: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === 'rtl';
    const flip = rtl ? r.left < MARGIN : r.right > innerWidth - MARGIN;
    const shift = Math.min(0, innerHeight - MARGIN - r.bottom);
    setPlace({ flip, shift });
  }, []);
  return (
    <MenuList
      {...props}
      menuRef={ref}
      start="first"
      className={`menu menu-sub${place?.flip ? ' menu-sub-flip' : ''}`}
      // Lined up with its item: the menu's padding and border sit above the first item. Placed
      // before it is painted; hidden meanwhile, it could not take the focus.
      style={{ top: top - 7 + (place?.shift ?? 0) }}
    />
  );
}

const MARGIN = 8;

interface ButtonProps {
  /** Visible text of the trigger; also its accessible name unless `ariaLabel` is given. */
  label?: string;
  ariaLabel?: string;
  /** Lucide icon shown before the label (or alone, for icon-only triggers). */
  icon?: string;
  /** Tooltip text for icon-only triggers. */
  tooltip?: string;
  entries: MenuEntry[];
  /** Which edge of the trigger the menu lines up with (logical, so it flips in RTL). */
  align?: 'start' | 'end';
  className?: string;
}

/**
 * A menu button (WAI-ARIA APG "menu button" pattern): Enter, Space or Arrow Down opens the menu on
 * its first item, Arrow Up on its last; a click outside dismisses it. See MenuList for the keys.
 */
export function MenuButton({
  label,
  ariaLabel,
  icon,
  tooltip,
  entries,
  align = 'start',
  className = '',
}: ButtonProps) {
  const [open, setOpen] = useState<'first' | 'last' | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (refocus = true) => {
    setOpen(null);
    if (refocus) buttonRef.current?.focus();
  };

  // Dismiss on a pointer press outside the menu and its button.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);

  const onButtonKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setOpen('first');
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen('last');
    }
  };

  const iconOnly = !label;
  return (
    <div className={`menu-root ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        id={`${id}-button`}
        className={`ghost menu-trigger${iconOnly ? ' icon-button' : ''}`}
        aria-haspopup="menu"
        aria-expanded={!!open}
        aria-controls={open ? `${id}-menu` : undefined}
        aria-label={ariaLabel}
        data-tooltip={iconOnly && !open ? tooltip : undefined}
        onClick={() => (open ? close() : setOpen('first'))}
        onKeyDown={onButtonKey}
      >
        {icon && <UiIcon name={icon} />}
        {label && <span>{label}</span>}
        {!iconOnly && <UiIcon name="chevron-down" size={14} />}
      </button>
      {open && (
        <MenuList
          menuRef={menuRef}
          id={`${id}-menu`}
          labelledBy={`${id}-button`}
          className={`menu menu-${align}`}
          entries={entries}
          start={open}
          onClose={close}
        />
      )}
    </div>
  );
}

interface ContextMenuProps {
  /** Where it opens, in window coordinates: the pointer, or the middle of what it is for. */
  x: number;
  y: number;
  /** Accessible name of the menu. */
  label: string;
  entries: MenuEntry[];
  /** The element the menu is rendered in (it takes that element's direction and theme). */
  host: Element;
  /** `refocus`: Escape or a chosen item (focus goes back to the canvas); false for a click outside. */
  onClose(refocus: boolean): void;
}

/**
 * A context menu at a point, kept inside the window. In RTL it opens to the left of the point.
 * Escape, a chosen item or a press outside closes it.
 */
export function ContextMenu({ x, y, label, entries, host, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width: w, height: h } = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === 'rtl';
    const fitsAfter = x + w <= innerWidth - MARGIN;
    const fitsBefore = x - w >= MARGIN;
    let left = rtl ? (fitsBefore ? x - w : x) : fitsAfter ? x : x - w;
    left = Math.max(MARGIN, Math.min(left, innerWidth - MARGIN - w));
    let top = y + h <= innerHeight - MARGIN ? y : y - h;
    top = Math.max(MARGIN, Math.min(top, innerHeight - MARGIN - h));
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onCloseRef.current(false);
    };
    const onResize = () => onCloseRef.current(false);
    document.addEventListener('pointerdown', onDown, true);
    addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      removeEventListener('resize', onResize);
    };
  }, []);

  return createPortal(
    <div
      className="context-menu-layer"
      // The browser's own menu would open over this one.
      onContextMenu={(e) => e.preventDefault()}
    >
      <MenuList
        menuRef={ref}
        label={label}
        // `nokey`: React Flow ignores keys pressed here (Delete would remove the selection).
        className="menu context-menu nokey"
        // Moved into the window before it is painted (a hidden menu could not take the focus).
        style={pos ?? { left: x, top: y }}
        entries={entries}
        start="first"
        onClose={(refocus) => onCloseRef.current(refocus)}
      />
    </div>,
    host,
  );
}

/** "Ctrl+S" on Windows and Linux, "⌘S" on macOS. */
export const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
export function shortcut(keys: string): string {
  if (!IS_MAC) return keys;
  return keys.replace('Ctrl+', '⌘').replace('Shift+', '⇧').replace('Alt+', '⌥');
}
