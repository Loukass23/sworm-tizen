/**
 * The single, app-lifetime `<object type="application/avplayer">`.
 *
 * Tizen's AVPlay is a global singleton that binds to the (only) avplayer object
 * in the document. Mounting it once — instead of recreating it on every player
 * session — avoids re-instantiating the native video plane (and, in wrapped /
 * desktop runtimes, Chrome's plugin placeholder), keeping VRAM and the JS heap
 * flat across repeated playback. `MediaSurface` toggles its visibility by
 * driving the `data-active` attribute.
 *
 * No-op outside Tizen (`webapis.avplay` absent), so it renders nothing in a
 * plain browser.
 */
export function AvPlayOutlet() {
  if (typeof window === "undefined" || !window.webapis?.avplay) return null

  return (
    <object
      id="av-player"
      type="application/avplayer"
      className="av-play-outlet"
      aria-hidden="true"
    />
  )
}
