/**
 * A popover anchored to its trigger (UX2-13). Wide windows use it for menus and dropdown lists
 * instead of a full Sheet. It opens below the trigger and flips above when there is no room
 * underneath, closes on Escape and on a click outside, and hands focus back to the trigger.
 *
 * The caller owns the trigger: render it as `trigger` and keep `open` in state. The popover is
 * absolutely positioned inside a relative wrapper, so it needs no portal and no measuring
 * library; the wrapper raises its zIndex while open so the list draws above later siblings.
 */
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useTheme } from "../theme.tsx";
import { radius, space } from "../tokens.ts";
import { keyOf } from "./focus.ts";

export type PopoverProps = {
  open: boolean;
  onClose: () => void;
  /** The control that opens the popover; focus returns to it on close. */
  trigger: ReactNode;
  children?: ReactNode;
  /** "listbox" for an option list, "menu" for actions, "dialog" for anything else. */
  role?: "dialog" | "listbox" | "menu";
  accessibilityLabel: string;
  /** Which edge of the trigger the popover lines up with (logical: follows RTL). */
  align?: "start" | "end";
  /** Popover width; defaults to the trigger's width with a 220 px floor. */
  width?: number;
  /** Rough height used to decide whether to flip above the trigger. */
  estimatedHeight?: number;
  /** Extra keys (arrows, Enter) for list popovers; Escape is handled here. */
  onKeyDown?: (key: string, event: unknown) => void;
  testID?: string | undefined;
};

type DomNode = {
  contains?: (n: unknown) => boolean;
  focus?: () => void;
  getBoundingClientRect?: () => { bottom: number; top: number };
};

export function Popover({
  open,
  onClose,
  trigger,
  children,
  role = "dialog",
  accessibilityLabel,
  align = "start",
  width,
  estimatedHeight = 320,
  onKeyDown,
  testID,
}: PopoverProps) {
  const { color, glass } = useTheme();
  const window = useWindowDimensions();
  const wrapRef = useRef<unknown>(null);
  const [above, setAbove] = useState(false);
  const wasOpen = useRef(false);

  // Flip above the trigger when the space below is smaller than the list and above is larger.
  useEffect(() => {
    if (!open) return;
    const node = wrapRef.current as unknown as DomNode | null;
    const rect = node?.getBoundingClientRect?.();
    if (!rect) return;
    const below = window.height - rect.bottom;
    setAbove(below < estimatedHeight && rect.top > below);
  }, [open, window.height, estimatedHeight]);

  // Web: Escape anywhere and a pointer-down outside the wrapper close it.
  useEffect(() => {
    if (!open || Platform.OS !== "web" || typeof document === "undefined") return;
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: Event) => {
      const node = wrapRef.current as unknown as DomNode | null;
      if (node?.contains && !node.contains(e.target)) onClose();
    };
    document.addEventListener("keydown", onDocKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onDocKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, onClose]);

  // Focus goes back to the trigger when the popover closes.
  useEffect(() => {
    if (wasOpen.current && !open) {
      const node = wrapRef.current as unknown as {
        querySelector?: (s: string) => DomNode | null;
      } | null;
      node
        ?.querySelector?.("[data-popover-trigger] [tabindex], [data-popover-trigger] button")
        ?.focus?.();
    }
    wasOpen.current = open;
  }, [open]);

  return (
    <View
      ref={(n) => {
        wrapRef.current = n;
      }}
      style={[styles.wrap, open ? styles.raised : null]}
      testID={testID}
    >
      <View {...(Platform.OS === "web" ? { dataSet: { popoverTrigger: "" } } : {})}>{trigger}</View>
      {open ? (
        <View
          testID={testID ? `${testID}-popover` : undefined}
          // "listbox" is a web ARIA role React Native's Role type does not list; RN-web passes it on.
          {...({ role } as object)}
          aria-label={accessibilityLabel}
          accessibilityLabel={accessibilityLabel}
          onKeyDown={(e: unknown) => {
            const key = keyOf(e);
            if (key === "Escape") {
              onClose();
              return;
            }
            if (key) onKeyDown?.(key, e);
          }}
          style={[
            styles.pop,
            above ? styles.above : styles.below,
            align === "end" ? styles.alignEnd : styles.alignStart,
            {
              width: width ?? "100%",
              minWidth: 220,
              backgroundColor: color.surfaceRaised,
              borderColor: color.border,
            },
            // Opaque raised surface (list text stays readable) with the glass float shadow.
            Platform.OS === "web" ? ({ boxShadow: glass.shadowElevated } as object) : null,
          ]}
        >
          {children}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "relative" },
  raised: { zIndex: 50 },
  pop: {
    position: "absolute",
    zIndex: 50,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.xs,
    gap: space.xs,
    maxHeight: 360,
    overflow: "hidden",
    elevation: 6,
  },
  below: { top: "100%", marginTop: space.xs },
  above: { bottom: "100%", marginBottom: space.xs },
  alignStart: { start: 0 },
  alignEnd: { end: 0 },
});
