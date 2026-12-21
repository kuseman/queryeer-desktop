import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import ReactDOM from "react-dom";

import type { ComboboxOption, ComboboxProps } from "@queryeer/api/components/Combobox";

// Plugins render it as `context.components.Combobox`: the props are the API's
export type { ComboboxOption, ComboboxProps };

const DEFAULT_MAX_OPTIONS = 200;
const POPUP_MAX_HEIGHT = 260;
/** Options a Page Down or Page Up moves when the list's height isn't known (it isn't drawn yet, or in tests) */
const DEFAULT_PAGE_SIZE = 10;
const POPUP_GAP = 2;

type Placement = { left: number; width: number; top?: number; bottom?: number; maxHeight: number };

function toOption(option: string | ComboboxOption): ComboboxOption {
  return typeof option === "string" ? { value: option } : option;
}

/** The options to list for `text`: see `ComboboxProps.filter`. */
export function filterComboboxOptions(
  options: ReadonlyArray<string | ComboboxOption>,
  text: string,
  filter: "contains" | "none" = "contains"
): ComboboxOption[] {
  const all = options.map(toOption);
  const needle = text.trim().toLowerCase();
  if (filter === "none" || !needle) {
    return all;
  }
  return all.filter(
    (option) => option.value.toLowerCase().includes(needle) || (option.label?.toLowerCase().includes(needle) ?? false)
  );
}

/** Below the field, or above it when there is more room there; inside the window. */
function placePopup(field: DOMRect): Placement {
  const below = window.innerHeight - field.bottom - POPUP_GAP;
  const above = field.top - POPUP_GAP;
  const width = Math.max(field.width, 160);
  const left = Math.max(0, Math.min(field.left, window.innerWidth - width));
  if (below >= Math.min(POPUP_MAX_HEIGHT, 120) || below >= above) {
    return { left, width, top: field.bottom + POPUP_GAP, maxHeight: Math.max(0, Math.min(POPUP_MAX_HEIGHT, below - 4)) };
  }
  return { left, width, bottom: window.innerHeight - field.top + POPUP_GAP, maxHeight: Math.min(POPUP_MAX_HEIGHT, above - 4) };
}

function samePlacement(a: Placement | undefined, b: Placement): boolean {
  return a !== undefined
    && a.left === b.left
    && a.width === b.width
    && a.top === b.top
    && a.bottom === b.bottom
    && a.maxHeight === b.maxHeight;
}

export function Combobox({
  value,
  onChange,
  options,
  filter = "contains",
  maxOptions = DEFAULT_MAX_OPTIONS,
  summary,
  onOpen,
  placeholder,
  disabled = false,
  id,
  ariaLabel,
  toggleLabel = "Show suggestions",
  className = "",
  inputClassName = ""
}: ComboboxProps): JSX.Element {
  const listId = `q-combobox-${useId().replace(/:/g, "")}`;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  // Set by the keys that move the highlight: only then is it scrolled into view, so hovering never moves the list
  const scrollToActive = useRef(false);
  const [open, setOpenState] = useState(false);
  const [active, setActive] = useState(-1);
  const [placement, setPlacement] = useState<Placement | undefined>(undefined);

  const shown = filterComboboxOptions(options, value, filter).slice(0, Math.max(0, maxOptions));
  // Open, and with something to show: only then does the list take Escape, the toggle and aria-expanded
  const listed = open && !disabled && (Boolean(summary) || shown.length > 0);
  const shownKey = shown.map((option) => option.value).join("\u0000");

  const setOpen = useCallback(
    (next: boolean) => {
      if (next && !open) {
        onOpen?.();
      }
      setOpenState(next);
      setActive(-1);
    },
    [open, onOpen]
  );

  // A field disabled while the list is open may not get a blur
  useEffect(() => {
    if (disabled && open) {
      setOpenState(false);
      setActive(-1);
    }
  }, [disabled, open]);

  // Other options, e.g. loaded or reordered: the highlight would land on another one
  useEffect(() => {
    setActive(-1);
  }, [shownKey]);

  const place = useCallback(() => {
    if (wrapperRef.current) {
      const next = placePopup(wrapperRef.current.getBoundingClientRect());
      setPlacement((current) => (samePlacement(current, next) ? current : next));
    }
  }, []);

  useLayoutEffect(() => {
    if (listed) {
      place();
    }
  }, [listed, place, shown.length, summary]);

  useEffect(() => {
    if (!listed) {
      return undefined;
    }
    // Like a native select: scrolling anything but the list closes it, so it doesn't float over a field scrolled away
    const onScroll = (event: Event): void => {
      if (popupRef.current && event.target instanceof Node && popupRef.current.contains(event.target)) {
        return;
      }
      setOpenState(false);
      setActive(-1);
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [listed, place]);

  // The highlight moved by a key: keep it in the visible part of the list, which scrolls once there are many options
  useEffect(() => {
    if (!scrollToActive.current) {
      return;
    }
    scrollToActive.current = false;
    if (active >= 0) {
      document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [active, listId]);

  /** The options that fit in the list's visible height: what Page Down and Page Up move */
  const pageSize = (): number => {
    const list = listRef.current;
    const option = list?.querySelector<HTMLElement>(".q-combobox-option");
    if (!list || !option || list.clientHeight <= 0 || option.offsetHeight <= 0) {
      return DEFAULT_PAGE_SIZE;
    }
    return Math.max(1, Math.floor(list.clientHeight / option.offsetHeight));
  };

  // Only a key that really moves the highlight scrolls: an unchanged one renders nothing, which would leave the flag set
  const moveActive = (next: (current: number) => number): void => {
    const target = next(active);
    if (target !== active) {
      scrollToActive.current = true;
      setActive(target);
    }
  };

  const choose = (option: ComboboxOption): void => {
    onChange(option.value);
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      moveActive((current) => Math.min(current + 1, shown.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive((current) => Math.max(current - 1, -1));
    } else if (event.key === "PageDown") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const page = pageSize();
      moveActive((current) => Math.min(current < 0 ? page - 1 : current + page, shown.length - 1));
    } else if (event.key === "PageUp" && listed) {
      event.preventDefault();
      const page = pageSize();
      moveActive((current) => (current < 0 ? current : Math.max(current - page, 0)));
    } else if (event.key === "Enter" && listed && active >= 0 && active < shown.length) {
      event.preventDefault();
      choose(shown[active]);
    } else if (event.key === "Escape" && listed) {
      // Closes the list only, not a dialog around the field
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };

  const hasList = listed && shown.length > 0;
  const popup =
    listed && placement
      ? ReactDOM.createPortal(
          <div
            ref={popupRef}
            className="q-combobox-popup"
            style={{
              left: placement.left,
              width: placement.width,
              top: placement.top,
              bottom: placement.bottom,
              maxHeight: placement.maxHeight
            }}
            onMouseDown={(event) => {
              // Keeps the focus in the field, so its blur doesn't close the list first; and React events from the
              // portal would otherwise reach the field's parents, e.g. a clickable row
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => event.stopPropagation()}
          >
            {summary && <div className="q-combobox-summary">{summary}</div>}
            {hasList && (
              <ul ref={listRef} id={listId} role="listbox" className="q-combobox-list">
                {shown.map((option, position) => (
                  <li
                    key={`${position}-${option.value}`}
                    id={`${listId}-${position}`}
                    role="option"
                    aria-selected={position === active}
                    className={position === active ? "q-combobox-option q-combobox-option-active" : "q-combobox-option"}
                    // A moving mouse, not mouseenter: scrolling the list under a resting pointer fires mouseenter on
                    // the option that lands under it, which would take the highlight from the keys
                    onMouseMove={() => {
                      if (position !== active) {
                        setActive(position);
                      }
                    }}
                    onClick={() => choose(option)}
                  >
                    <span className="q-combobox-option-label">{option.label ?? option.value}</span>
                    {option.detail && <span className="q-combobox-option-detail">{option.detail}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={wrapperRef} className={`q-combobox ${className}`.trim()}>
      <input
        ref={inputRef}
        id={id}
        className={`q-combobox-input ${inputClassName}`.trim()}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={hasList}
        aria-controls={hasList ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={hasList && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.currentTarget.value);
          if (!open) {
            setOpen(true);
          } else {
            setActive(-1);
          }
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
      />
      <button
        type="button"
        className="q-combobox-toggle"
        aria-label={toggleLabel}
        tabIndex={-1}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          inputRef.current?.focus();
          // A list open with nothing to show looks closed, so the toggle opens it (onOpen may load options)
          if (listed) {
            setOpen(false);
          } else {
            onOpen?.();
            setOpenState(true);
            setActive(-1);
          }
        }}
      >
        ▾
      </button>
      {popup}
    </div>
  );
}
