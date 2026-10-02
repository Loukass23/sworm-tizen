import { useEffect } from "react"
import { FocusContext, setFocus, useFocusable, useScopeLayout } from "@/lib/navigation"

interface ExitDialogProps {
  title?: string
  message?: string
  confirmLabel?: string
  cancelLabel?: string
  onCancel: () => void
  onConfirm: () => void
}

const DIALOG_FOCUS_KEY = "exit-dialog"

/**
 * TV-navigable confirmation dialog, wrapped in a `FocusContext` with
 * `isFocusBoundary` so D-pad focus is trapped inside while it is shown. It is
 * shared by the app-exit prompt and the "leave this stream?" prompt — the copy
 * and button labels are supplied by the caller.
 */
export function ExitDialog({
  title = "Exit SwormHarbor?",
  message = "Your playback progress is saved automatically.",
  confirmLabel = "Exit",
  cancelLabel = "Cancel",
  onCancel,
  onConfirm,
}: ExitDialogProps) {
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
    // Default to Cancel so a stray Enter never confirms.
    void setFocus("exit-cancel")
  }, [])

  useScopeLayout(DIALOG_FOCUS_KEY, { mode: "row" })

  return (
    <FocusContext.Provider value={DIALOG_FOCUS_KEY}>
      <div ref={dialogRef} className="dialog-scrim" role="dialog" aria-modal="true" aria-label={title}>
        <div className="dialog">
          <p className="dialog__title">{title}</p>
          <p className="dialog__message">{message}</p>
          <div className="dialog__actions">
            <button
              ref={cancelRef}
              type="button"
              data-focused={cancelFocused}
              className="player__btn tv-focusable"
              onClick={onCancel}
            >
              {cancelLabel}
            </button>
            <button
              ref={confirmRef}
              type="button"
              data-focused={confirmFocused}
              className="player__btn tv-focusable"
              onClick={onConfirm}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </FocusContext.Provider>
  )
}
