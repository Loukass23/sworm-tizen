import { Component, type ErrorInfo, type ReactNode } from "react"
import { reportClientError } from "@/lib/reportError"
import { ErrorFallback } from "./ErrorFallback"

interface ErrorBoundaryProps {
  children: ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
}

/**
 * Top-level boundary so an unhandled render/effect exception never leaves the
 * TV on a blank screen. The fallback is D-pad navigable ("Reload").
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Unhandled UI error", error, info.componentStack)
    reportClientError("boundary", `${error.message} :: ${info.componentStack ?? ""}`)
  }

  private reload = (): void => {
    this.setState({ error: null })
    window.location.reload()
  }

  render(): ReactNode {
    if (this.state.error) {
      return <ErrorFallback message={this.state.error.message} onReload={this.reload} />
    }
    return this.props.children
  }
}
