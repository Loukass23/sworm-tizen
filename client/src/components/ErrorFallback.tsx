import { useEffect } from "react"
import { setFocus, useFocusable, useScopeLayout } from "@/lib/navigation"

interface ErrorFallbackProps {
  message: string
  onReload: () => void
}

/** TV-navigable fallback rendered by the root `ErrorBoundary`. */
export function ErrorFallback({ message, onReload }: ErrorFallbackProps) {
  const { ref, focused } = useFocusable({
    focusKey: "error-reload",
    onEnterPress: onReload,
  })

  useEffect(() => {
    void setFocus("error-reload")
  }, [])

  useScopeLayout("root", { mode: "auto" })

  return (
    <div className="error-screen" role="alert">
      <h1 className="error-screen__title">Something went wrong</h1>
      <p className="error-screen__message">{message}</p>
      <button
        ref={ref}
        type="button"
        data-focused={focused}
        className="player__btn tv-focusable"
        onClick={onReload}
      >
        Reload
      </button>
    </div>
  )
}
