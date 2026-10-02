
export interface RatingBadgeProps {
  source: "imdb" | "tmdb" | "rt" | "mal"
  value: number | string | null | undefined
}

export function RatingBadge({ source, value }: RatingBadgeProps) {
  if (value == null || value === "" || value === 0) return null

  let label: string
  let displayValue: string
  let colorClass: string

  switch (source) {
    case "imdb":
      label = "IMDb"
      displayValue = typeof value === "number" ? value.toFixed(1) : String(value)
      colorClass = "rating-badge--imdb"
      break
    case "tmdb":
      label = "TMDB"
      displayValue = typeof value === "number" ? `${Math.round(value * 10)}%` : String(value)
      colorClass = "rating-badge--tmdb"
      break
    case "rt":
      label = "RT"
      displayValue = typeof value === "number" ? `${value}%` : String(value)
      colorClass = "rating-badge--rt"
      break
    case "mal":
      label = "MAL"
      displayValue = typeof value === "number" ? value.toFixed(2) : String(value)
      colorClass = "rating-badge--mal"
      break
  }

  return (
    <span className={`badge rating-badge ${colorClass}`} aria-label={`${label} rating ${displayValue}`}>
      <span className="rating-badge__source">{label}</span>
      <span className="rating-badge__value">{displayValue}</span>
    </span>
  )
}
