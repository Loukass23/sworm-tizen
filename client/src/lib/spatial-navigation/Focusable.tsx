import type { ComponentPropsWithoutRef, ReactNode } from "react"
import { useFocusable } from "./useFocusable"
import type { FocusableOptions, FocusableRenderState } from "./types"

export interface FocusableProps
  extends FocusableOptions,
    Omit<ComponentPropsWithoutRef<"div">, "onFocus" | "onBlur" | "children"> {
  /** Static content, or a render function that receives the focus state. */
  children?: ReactNode | ((state: FocusableRenderState) => ReactNode)
}

/**
 * A D-pad navigable container. Adds the `tv-focusable` class and a
 * `data-focused` attribute; the visual treatment lives in CSS so focus changes
 * never touch React layout.
 */
export function Focusable({
  focusKey,
  onEnterPress,
  onFocus,
  onBlur,
  onBackPress,
  disabled = false,
  autoFocus = false,
  className,
  children,
  ...rest
}: FocusableProps) {
  const { ref, focused } = useFocusable<HTMLDivElement>({
    focusKey,
    onEnterPress,
    onFocus,
    onBlur,
    onBackPress,
    disabled,
    autoFocus,
  })

  return (
    <div
      ref={ref}
      data-focused={focused}
      className={className ? `tv-focusable ${className}` : "tv-focusable"}
      {...rest}
    >
      {typeof children === "function" ? children({ focused }) : children}
    </div>
  )
}
