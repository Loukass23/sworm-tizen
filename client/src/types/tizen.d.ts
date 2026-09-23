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
    exit?: () => void
  }

  interface TizenNamespace {
    application: {
      getCurrentApplication: () => TizenApplication
    }
  }

  interface AvPlayListener {
    onbufferingstart?: () => void
    onbufferingprogress?: (percent: number) => void
    onbufferingcomplete?: () => void
    oncurrentplaytime?: (currentTimeMs: number) => void
    onstreamcompleted?: () => void
    onerror?: (eventType: string) => void
    onevent?: (eventType: string, eventData?: string) => void
    onsubtitlechange?: (duration: number, text: string) => void
    ondisplaymodechanged?: () => void
    ondrmevent?: (drmType: string, drmData: unknown) => void
  }

  /**
   * A single track reported by `getTotalTrackInfo()`.
   *
   * `type` is `AUDIO` / `VIDEO` / `TEXT` and `index` is the value to pass to
   * `setSelectTrack(type, index)`. `extra_info` is a **JSON-formatted string**
   * (not an object) carrying codec/language details and must be parsed.
   */
  interface AvPlayTrackInfo {
    index: number
    type: string
    extra_info?: string
    language?: string
  }

  interface WebApisAvPlay {
    open: (url: string) => void
    close: () => void
    prepare: () => void
    prepareAsync: (onSuccess?: () => void, onError?: (error: unknown) => void) => void
    play: () => void
    pause: () => void
    stop: () => void
    seekTo: (positionMs: number, onSuccess?: () => void, onError?: (error: unknown) => void) => void
    jumpForward: (offsetMs: number, onSuccess?: () => void, onError?: (error: unknown) => void) => void
    jumpBackward: (offsetMs: number, onSuccess?: () => void, onError?: (error: unknown) => void) => void
    getCurrentTime: () => number
    getDuration: () => number
    getState: () => string
    /** Only valid while the player is in READY, PLAYING or PAUSED. */
    getTotalTrackInfo: () => AvPlayTrackInfo[]
    /** Select an audio/video/text track by its `index`. */
    setSelectTrack: (type: string, index: number) => void
    setDisplayRect: (x: number, y: number, width: number, height: number) => void
    setDisplayMethod: (method: string) => void
    setListener: (listener: AvPlayListener) => void
    setTimeoutForBuffering: (timeoutMs: number) => void
    PLAYER_STATE_NONE?: string
    PLAYER_STATE_IDLE?: string
    PLAYER_STATE_READY?: string
    PLAYER_STATE_PLAYING?: string
    PLAYER_STATE_PAUSED?: string
  }

  interface WebApisNamespace {
    avplay: WebApisAvPlay
  }

  interface Window {
    tizen?: TizenNamespace
    webapis?: WebApisNamespace
  }
}
