import { useEffect } from "react"
import {
  FocusContext,
  setFocus,
  useBackKey,
  useFocusable,
  useScopeLayout,
} from "@/lib/navigation"

/** One row in the card action menu. */
export interface CardMenuAction {
  id: string
  label: string
  onSelect: () => void
  /** Rendered but skipped by the D-pad (e.g. "not synced"). */
  disabled?: boolean
}

interface MediaCardMenuProps {
  title: string
  subtitle?: string | null
  posterUrl?: string | null
  actions: CardMenuAction[]
  onClose: () => void
}

const MENU_KEY = "card-menu"
const MENU_CLOSE_KEY = "card-menu-close"

/**
 * Stremio-style context menu opened by holding Enter on a media card.
 *
 * Trapped inside a `FocusContext` boundary (mirroring `StreamPicker`) so the
 * D-pad cannot escape back into the shelf while it is open; Back closes it and
 * the caller restores focus to the originating card.
 */
export function MediaCardMenu({
  title,
  subtitle,
  posterUrl,
  actions,
  onClose,
}: MediaCardMenuProps) {
  const { ref: menuRef } = useFocusable({
    focusKey: MENU_KEY,
    focusable: false,
    trackChildren: true,
    saveLastFocusedChild: true,
    isFocusBoundary: true,
  })

  useScopeLayout(MENU_KEY, { mode: "column" })
  useBackKey(onClose)

  const firstAction = actions.find((action) => !action.disabled)

  useEffect(() => {
    void setFocus(firstAction ? `card-menu-${firstAction.id}` : MENU_CLOSE_KEY)
    // Focus only on mount; the action set can change as state resolves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <FocusContext.Provider value={MENU_KEY}>
      <div className="card-menu-scrim" role="dialog" aria-modal="true" aria-label={`Actions for ${title}`}>
        <div ref={menuRef} className="card-menu">
          <div className="card-menu__header">
            {posterUrl && (
              <img className="card-menu__poster" src={posterUrl} alt="" loading="lazy" />
            )}
            <div className="card-menu__meta">
              <p className="card-menu__title">{title}</p>
              {subtitle && <p className="card-menu__subtitle">{subtitle}</p>}
            </div>
          </div>

          <ul className="card-menu__list">
            {actions.map((action) => (
              <MenuRow key={action.id} action={action} onClose={onClose} />
            ))}
          </ul>

          <div className="card-menu__actions">
            <CloseButton onClose={onClose} />
          </div>
        </div>
      </div>
    </FocusContext.Provider>
  )
}

function MenuRow({ action, onClose }: { action: CardMenuAction; onClose: () => void }) {
  const select = () => {
    action.onSelect()
    onClose()
  }
  const { ref, focused } = useFocusable({
    focusKey: `card-menu-${action.id}`,
    onEnterPress: select,
    focusable: !action.disabled,
    accessibilityLabel: action.label,
  })

  return (
    <li>
      <button
        ref={ref}
        type="button"
        data-focused={focused}
        data-disabled={action.disabled || undefined}
        className="card-menu__item tv-focusable"
        aria-disabled={action.disabled}
        onClick={() => !action.disabled && select()}
      >
        {action.label}
      </button>
    </li>
  )
}

function CloseButton({ onClose }: { onClose: () => void }) {
  const { ref, focused } = useFocusable({
    focusKey: MENU_CLOSE_KEY,
    onEnterPress: onClose,
    accessibilityLabel: "Close",
  })
  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      className="player__btn tv-focusable"
      onClick={onClose}
    >
      Close
    </button>
  )
}
