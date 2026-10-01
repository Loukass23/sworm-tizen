import { useFocusable } from "@/lib/navigation"
import { ROOMS, roomNavKey, type RoomId } from "@/lib/rooms"

interface RoomNavProps {
  active: RoomId
  onNavigate: (room: RoomId) => void
}

/**
 * Harbor-style top dock: the room switcher rendered as the first row of every
 * room. Each chip is a D-pad focusable key (`room-<id>`), so the screen that
 * owns the grid can move focus between the dock and its content.
 */
export function RoomNav({ active, onNavigate }: RoomNavProps) {
  return (
    <nav className="roomnav" aria-label="Rooms">
      {ROOMS.map((room) => (
        <RoomChip
          key={room.id}
          id={room.id}
          label={room.label}
          icon={room.icon}
          active={room.id === active}
          onSelect={() => onNavigate(room.id)}
        />
      ))}
    </nav>
  )
}

function RoomChip({
  id,
  label,
  icon,
  active,
  onSelect,
}: {
  id: RoomId
  label: string
  icon: string
  active: boolean
  onSelect: () => void
}) {
  const { ref, focused } = useFocusable({
    focusKey: roomNavKey(id),
    onEnterPress: onSelect,
    accessibilityLabel: label,
  })

  return (
    <button
      ref={ref}
      type="button"
      data-focused={focused}
      data-active={active}
      className="roomnav__chip tv-focusable"
      aria-label={label}
      aria-current={active ? "page" : undefined}
      onClick={onSelect}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" className="roomnav__icon">
        <path d={icon} fill="currentColor" />
      </svg>
      <span className="roomnav__label">{label}</span>
    </button>
  )
}
