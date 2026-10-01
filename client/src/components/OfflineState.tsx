import { useEffect } from "react"
import { setFocus, useFocusable } from "@/lib/navigation"

interface OfflineStateProps {
  onRetry: () => void
}

/** Shown when the catalog is unreachable after retries. */
export function OfflineState({ onRetry }: OfflineStateProps) {
  const { ref, focused } = useFocusable({
    focusKey: "offline-retry",
    onEnterPress: onRetry,
  })

  useEffect(() => {
    void setFocus("offline-retry")
  }, [])

  return (
    <div className="offline" role="alert" aria-label="Server unreachable">
      <p className="offline__title">Can’t reach the SwormHarbor server</p>
      <p className="offline__message">
        Check that the backend is running and on the same network, then retry.
      </p>
      <button
        ref={ref}
        type="button"
        data-focused={focused}
        className="player__btn tv-focusable"
        onClick={onRetry}
      >
        Retry
      </button>
    </div>
  )
}
