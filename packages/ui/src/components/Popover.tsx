/// <reference path="../react-dom.d.ts" />
/**
 * A popover anchored to its trigger (UX2-13). Wide windows use it for menus and dropdown lists
 * instead of a full Sheet. It opens below the trigger and flips above when there is no room
 * underneath, closes on Escape and on a click outside, and hands focus back to the trigger
 * (except when closed via an outside click).
 *
 * On web, the popup portals into `document.body` with fixed viewport coordinates so overflow
 * containers and stacking contexts never clip or obscure it. On native / RNTL it renders inline
 * with a high zIndex.
 */
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Platform, StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import { useDirection, useTheme } from "../theme.tsx";
import { radius, space } from "../tokens.ts";
import { keyOf } from "./focus.ts";

export type PopoverProps = {
  open: boolean;
  onClose: () => void;
  /** The control that opens the popover; focus returns to it on close. */
  trigger: ReactNode;
  children?: ReactNode | undefined;
  /** "listbox" for an option list, "menu" for actions, "dialog" for anything else. */
  role?: "dialog" | "listbox" | "menu" | undefined;
  accessibilityLabel: string;
  /** Which edge of the trigger the popover lines up with (logical: follows RTL). */
  align?: "start" | "end" | undefined;
  /** Explicit popover width; overrides automatic trigger/minWidth sizing. */
  width?: number | undefined;
  /** Minimum popover width in px (defaults to 220). */
  minWidth?: number | undefined;
  /** Maximum popover width in px (defaults to 420, clamped to viewport). */
  maxWidth?: number | undefined;
  /** Rough height used to decide whether to flip above the trigger. */
  estimatedHeight?: number | undefined;
  /** Return focus to trigger on close (defaults to true; suppressed on outside click). */
  returnFocusOnClose?: boolean | undefined;
  /** Optional ref forwarded to the popup surface container. */
  popRef?: RefObject<unknown> | undefined;
  /** Extra keys (arrows, Enter) for list popovers; Escape is handled here. */
  onKeyDown?: ((key: string, event: unknown) => void) | undefined;
  testID?: string | undefined;
};

type DomRect = {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
};

type DomNode = {
  contains?: (n: unknown) => boolean;
  focus?: () => void;
  getBoundingClientRect?: () => DomRect;
  querySelector?: (selector: string) => DomNode | null;
};

type PortalCoords = {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth: number;
  maxWidth: number;
};

const VIEWPORT_MARGIN = 12;
const POPOVER_Z_INDEX = 1000;

const useIsomorphicLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

function clamp(value: number, lo: number, hi: number): number {
  if (hi < lo) return lo;
  return Math.max(lo, Math.min(hi, value));
}

export function Popover({
  open,
  onClose,
  trigger,
  children,
  role = "dialog",
  accessibilityLabel,
  align = "start",
  width,
  minWidth,
  maxWidth,
  estimatedHeight = 320,
  returnFocusOnClose = true,
  popRef,
  onKeyDown,
  testID,
}: PopoverProps) {
  const { color, glass } = useTheme();
  const dir = useDirection();
  const windowDims = useWindowDimensions();
  const wrapRef = useRef<unknown>(null);
  const internalPopRef = useRef<unknown>(null);
  const closedByOutsideRef = useRef(false);
  const wasOpen = useRef(false);
  const [above, setAbove] = useState(false);
  const [portalCoords, setPortalCoords] = useState<PortalCoords | null>(null);

  const canPortal =
    Platform.OS === "web" && typeof document !== "undefined" && Boolean(document.body);

  const setPopNode = useCallback(
    (node: unknown) => {
      internalPopRef.current = node;
      if (popRef) {
        (popRef as { current: unknown }).current = node;
      }
    },
    [popRef],
  );

  const measure = useCallback(() => {
    const node = wrapRef.current as unknown as DomNode | null;
    const rect = node?.getBoundingClientRect?.();
    if (!rect) return;
    const win = globalThis as { window?: { innerWidth?: number; innerHeight?: number } };
    const vw = typeof win.window?.innerWidth === "number" ? win.window.innerWidth : windowDims.width;
    const vh =
      typeof win.window?.innerHeight === "number" ? win.window.innerHeight : windowDims.height;

    const spaceBelow = vh - rect.bottom;
    const flipAbove = spaceBelow < estimatedHeight && rect.top > spaceBelow;
    setAbove(flipAbove);

    const effectiveMinWidth = width ?? Math.max(Math.ceil(rect.width), minWidth ?? 220);
    const effectiveMaxWidth = Math.min(maxWidth ?? 420, Math.max(200, vw - VIEWPORT_MARGIN * 2));
    const placedWidth = Math.min(effectiveMinWidth, effectiveMaxWidth);
    const maxHoriz = vw - placedWidth - VIEWPORT_MARGIN;

    // Start-aligned in LTR or end-aligned in RTL anchors to `left`; the opposite anchors to `right`.
    const alignLeft = (dir === "rtl") === (align === "end");
    const next: PortalCoords = {
      minWidth: placedWidth,
      maxWidth: effectiveMaxWidth,
    };

    if (flipAbove) {
      next.bottom = clamp(vh - rect.top + space.xs, VIEWPORT_MARGIN, vh - VIEWPORT_MARGIN);
    } else {
      next.top = clamp(rect.bottom + space.xs, VIEWPORT_MARGIN, vh - VIEWPORT_MARGIN);
    }

    if (alignLeft) {
      next.left = clamp(rect.left, VIEWPORT_MARGIN, maxHoriz);
    } else {
      next.right = clamp(vw - rect.right, VIEWPORT_MARGIN, maxHoriz);
    }

    setPortalCoords(next);
  }, [windowDims.width, windowDims.height, estimatedHeight, width, minWidth, maxWidth, dir, align]);

  // Measure on open and keep viewport coordinates synced on scroll/resize.
  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    closedByOutsideRef.current = false;
    measure();
    if (Platform.OS !== "web") return;
    const win = (
      globalThis as {
        window?: {
          addEventListener?: (
            type: string,
            listener: () => void,
            options?: boolean | AddEventListenerOptions,
          ) => void;
          removeEventListener?: (
            type: string,
            listener: () => void,
            options?: boolean | EventListenerOptions,
          ) => void;
        };
      }
    ).window;
    if (!win?.addEventListener || !win?.removeEventListener) return;
    win.addEventListener("scroll", measure, true);
    win.addEventListener("resize", measure);
    return () => {
      win.removeEventListener?.("scroll", measure, true);
      win.removeEventListener?.("resize", measure);
    };
  }, [open, measure]);

  // Web: Escape anywhere and a pointer-down outside BOTH trigger wrapper and portaled popover close it.
  useEffect(() => {
    if (!open || Platform.OS !== "web" || typeof document === "undefined") return;
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closedByOutsideRef.current = false;
        onClose();
      }
    };
    const onDown = (e: Event) => {
      const wrapNode = wrapRef.current as unknown as DomNode | null;
      const popNode = internalPopRef.current as unknown as DomNode | null;
      if (!wrapNode?.contains && !popNode?.contains) return;
      const inWrap = Boolean(wrapNode?.contains?.(e.target));
      const inPop = Boolean(popNode?.contains?.(e.target));
      if (!inWrap && !inPop) {
        closedByOutsideRef.current = true;
        onClose();
      }
    };
    document.addEventListener("keydown", onDocKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onDocKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, onClose]);

  // Focus returns to the trigger when closed via Escape or selection, never on outside click.
  useEffect(() => {
    if (wasOpen.current && !open) {
      if (returnFocusOnClose && !closedByOutsideRef.current) {
        const node = wrapRef.current as unknown as DomNode | null;
        node
          ?.querySelector?.("[data-popover-trigger] [tabindex], [data-popover-trigger] button")
          ?.focus?.();
      }
      closedByOutsideRef.current = false;
    }
    wasOpen.current = open;
  }, [open, returnFocusOnClose]);

  const portalStyle: ViewStyle | null = canPortal
    ? ({
        position: "fixed",
        zIndex: POPOVER_Z_INDEX,
        direction: dir,
        ...(portalCoords?.top !== undefined ? { top: portalCoords.top } : {}),
        ...(portalCoords?.bottom !== undefined ? { bottom: portalCoords.bottom } : {}),
        ...(portalCoords?.left !== undefined ? { left: portalCoords.left } : {}),
        ...(portalCoords?.right !== undefined ? { right: portalCoords.right } : {}),
        ...(width !== undefined ? { width } : {}),
        minWidth: portalCoords?.minWidth ?? width ?? minWidth ?? 220,
        maxWidth: portalCoords?.maxWidth ?? maxWidth ?? 420,
      } as unknown as ViewStyle)
    : null;

  const popup = open ? (
    <View
      ref={setPopNode}
      testID={testID ? `${testID}-popover` : undefined}
      // "listbox" is a web ARIA role React Native's Role type does not list; RN-web passes it on.
      {...({ role, ...(Platform.OS === "web" ? { dir } : {}) } as object)}
      aria-label={accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      onKeyDown={(e: unknown) => {
        const key = keyOf(e);
        if (key === "Escape") {
          closedByOutsideRef.current = false;
          onClose();
          return;
        }
        if (key) onKeyDown?.(key, e);
      }}
      style={[
        styles.pop,
        canPortal
          ? portalStyle
          : [
              above ? styles.above : styles.below,
              align === "end" ? styles.alignEnd : styles.alignStart,
              {
                width: width ?? "100%",
                minWidth: width ?? minWidth ?? 220,
                maxWidth: maxWidth ?? 420,
              },
            ],
        {
          backgroundColor: color.surfaceRaised,
          borderColor: color.borderStrong,
        },
        // Opaque raised surface (list text stays readable) with the glass float shadow.
        Platform.OS === "web" ? ({ boxShadow: glass.shadowElevated } as ViewStyle) : null,
      ]}
    >
      {children}
    </View>
  ) : null;

  return (
    <View
      ref={(n) => {
        wrapRef.current = n;
      }}
      style={[styles.wrap, open ? styles.raised : null]}
      testID={testID}
    >
      <View {...(Platform.OS === "web" ? { dataSet: { popoverTrigger: "" } } : {})}>{trigger}</View>
      {canPortal && popup ? createPortal(popup, document.body) : popup}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "relative" },
  raised: { zIndex: POPOVER_Z_INDEX },
  pop: {
    position: "absolute",
    zIndex: POPOVER_Z_INDEX,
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
