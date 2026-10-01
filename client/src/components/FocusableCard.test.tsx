import { describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import { FocusableCard } from "./FocusableCard"
import { setFocus } from "@/lib/navigation"
import { catalogFocusKey } from "@/lib/keys"
import type { CatalogItem } from "@/lib/api"

function item(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    imdb_id: "tt0133093",
    media_type: "movie",
    name: "The Matrix",
    year: 1999,
    poster_url: null,
    backdrop_url: null,
    description: null,
    ...overrides,
  }
}

const noop = () => undefined

describe("FocusableCard", () => {
  it("shows the rating, year and type badges when present", () => {
    const { container } = render(
      <FocusableCard
        item={item({ rating: 8.8 })}
        index={0}
        isFirst
        isLast
        onFocusItem={vi.fn()}
        onSelect={noop}
      />,
    )
    expect(screen.getByText("The Matrix")).toBeInTheDocument()
    expect(container.querySelector(".card__rating")?.textContent).toContain("8.8")
    expect(screen.getByText("1999")).toBeInTheDocument()
    // Movies never get the "Series" badge.
    expect(screen.queryByText("Series")).toBeNull()
  })

  it("omits the rating badge when the metadata has none", () => {
    const { container } = render(
      <FocusableCard
        item={item({ media_type: "series", rating: null })}
        index={0}
        isFirst
        isLast
        onFocusItem={vi.fn()}
        onSelect={noop}
      />,
    )
    expect(container.querySelector(".card__rating")).toBeNull()
    expect(screen.getByText("Series")).toBeInTheDocument()
  })

  it("falls back to the title initial when there is no poster", () => {
    render(
      <FocusableCard
        item={item()}
        index={0}
        isFirst
        isLast
        onFocusItem={vi.fn()}
        onSelect={noop}
      />,
    )
    expect(screen.getByText("T")).toBeInTheDocument()
  })

  it("scopes focus keys by row so a duplicate title stays independent", () => {
    const matrix = item({ rating: 8.8 })
    const { container } = render(
      <>
        <FocusableCard
          item={matrix}
          index={0}
          isFirst
          isLast
          rowId="row-a"
          onFocusItem={vi.fn()}
          onSelect={noop}
        />
        <FocusableCard
          item={matrix}
          index={0}
          isFirst
          isLast
          rowId="row-b"
          onFocusItem={vi.fn()}
          onSelect={noop}
        />
      </>,
    )

    act(() => {
      setFocus(catalogFocusKey(matrix, "row-a"))
    })

    // Only the row-a copy lights up; without row scoping both would.
    expect(container.querySelectorAll('.card[data-focused="true"]')).toHaveLength(1)
  })
})
