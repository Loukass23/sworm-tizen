import { Focusable, useSpatialNavigation } from "@/lib/spatial-navigation"

const NAV_ITEMS = ["Home", "Movies", "Shows", "Music", "Settings"]

const TILES = Array.from({ length: 12 }, (_, index) => `Title ${index + 1}`)

const tileFocusKey = (index: number) => `tile-${index + 1}`

export default function App() {
  const { focusKey } = useSpatialNavigation()

  return (
    <div className="flex h-full flex-col bg-neutral-950 text-neutral-100">
      <header className="flex items-baseline justify-between px-12 py-8">
        <h1 className="text-2xl font-semibold tracking-tight">Sworm</h1>
        <span className="text-sm text-neutral-500">direct play · tizen 9.0</span>
      </header>

      <div className="flex min-h-0 flex-1 gap-12 px-12 pb-12">
        <nav className="flex w-56 shrink-0 flex-col gap-3">
          {NAV_ITEMS.map((label, index) => (
            <Focusable
              key={label}
              focusKey={`nav-${label.toLowerCase()}`}
              autoFocus={index === 0}
              className="rounded-lg px-5 py-4 text-lg text-neutral-300"
              onClick={() => focusKey(tileFocusKey(0))}
            >
              {label}
            </Focusable>
          ))}
        </nav>

        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <h2 className="mb-6 text-lg font-medium text-neutral-500">Continue watching</h2>
          <div className="grid grid-cols-4 gap-6">
            {TILES.map((title, index) => (
              <Focusable
                key={title}
                focusKey={tileFocusKey(index)}
                className="flex aspect-video items-center justify-center rounded-xl bg-neutral-900 text-base text-neutral-200"
                onClick={() => undefined}
              >
                {title}
              </Focusable>
            ))}
          </div>
        </main>
      </div>
    </div>
  )
}
