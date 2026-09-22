export {}

declare global {
  interface TizenApplicationControlData {
    key: string
    value: string[]
  }

  interface TizenAppControl {
    operation?: string
    uri?: string
    mime?: string
    data?: TizenApplicationControlData[]
  }

  interface TizenApplication {
    getRequestedAppControl: (
      onSuccess?: (appControl: TizenAppControl) => void,
      onError?: (error: unknown) => void,
    ) => void
  }

  interface TizenNamespace {
    application: {
      getCurrentApplication: () => TizenApplication
    }
  }

  interface WebApisAvPlay {
    open: (url: string) => void
    prepare: () => void
    play: () => void
    pause: () => void
    stop: () => void
    seekTo: (positionMs: number, onSuccess?: () => void, onError?: (error: unknown) => void) => void
    getCurrentTime: () => number
    getDuration: () => number
  }

  interface WebApisNamespace {
    avplay: WebApisAvPlay
  }

  interface Window {
    tizen?: TizenNamespace
    webapis?: WebApisNamespace
  }
}
