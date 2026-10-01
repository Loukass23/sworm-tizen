import { describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { Shelf } from "./Shelf"
import { setFocus } from "@/lib/navigation"
import { catalogFocusKey } from "@/lib/keys"
import type { CatalogItem } from "@/lib/api"

const one: CatalogItem = {
  imdb_id: "tt1",
  media_type: "movie",
  name: "One",
  year: 2020,
  poster_url: null,
  backdrop_url: null,
  description: null,
}

describe("Shelf", () => {
  it("reveals the row whenever a card in it takes focus", () => {
    const spy = vi.spyOn(Element.prototype, "scrollIntoView")
    render(
      <Shelf title="Rail" items={[one]} rowId="r1" onFocusItem={vi.fn()} onSelect={vi.fn()} />,
    )

    act(() => {
      setFocus(catalogFocusKey(one, "r1"))
    })

    // Fires on focus gain (not only on a column change), so a row reached from
    // the row above always scrolls into view.
    expect(spy).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" })
    spy.mockRestore()
  })
})
