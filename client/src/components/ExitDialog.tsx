import { useEffect } from "react"
import { FocusContext, setFocus, useFocusable, useScopeLayout } from "@/lib/navigation"

interface ExitDialogProps {
  onCancel: () => void
  onConfirm: () => void
}

const DIALOG_FOCUS_KEY = "exit-dialog"

/**
 * TV-navigable exit confirmation. Wrapped in a `FocusContext` with
 * `isFocusBoundary` so D-pad focus is trapped inside the dialog while shown.
 */
export function ExitDialog({ onCancel, onConfirm }: ExitDialogProps) {
  const { ref: dialogRef } = useFocusable({
    focusKey: DIALOG_FOCUS_KEY,
    focusable: false,
    trackChildren: true,
    saveLastFocusedChild: true,
    isFocusBoundary: true,
  })

  const { ref: cancelRef, focused: cancelFocused } = useFocusable({
    focusKey: "exit-cancel",
    onEnterPress: onCancel,
  })

  const { ref: confirmRef, focused: confirmFocused } = useFocusable({
    focusKey: "exit-confirm",
    onEnterPress: onConfirm,
  })

  useEffect(() => {
    void setFocus("exit-cancel")
  }, [])

  useScopeLayout(DIALOG_FOCUS_KEY, { mode: "row" })

  return (
    <FocusContext.Provider value={DIALOG_FOCUS_KEY}>
      <div ref={dialogRef} className="dialog-scrim" role="dialog" aria-modal="true" aria-label="Exit SwormHarbor">
        <div className="dialog">
          <p className="dialog__title">Exit SwormHarbor?</p>
          <p className="dialog__message">Your playback progress is saved automatically.</p>
          <div className="dialog__actions">
            <button
              ref={cancelRef}
              type="button"
              data-focused={cancelFocused}
              className="player__btn tv-focusable"
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              ref={confirmRef}
              type="button"
              data-focused={confirmFocused}
              className="player__btn tv-focusable"
              onClick={onConfirm}
            >
              Exit
            </button>
          </div>
        </div>
      </div>
    </FocusContext.Provider>
  )
}
