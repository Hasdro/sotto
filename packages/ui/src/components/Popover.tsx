/// <reference path="../react-dom.d.ts" />
/**
 * A popover anchored to its trigger (UX2-13, D-164). Wide windows use it for menus and dropdown
 * lists instead of a full Sheet. It opens below the trigger and flips above when there is no room
 * underneath, closes on Escape, Tab and a click outside, and hands focus back to the trigger
 * (except after a click outside, where focus goes wherever the person clicked).
 *
 * On web the popup is portalled into `document.body` with fixed viewport coordinates: every
 * react-native-web View is `position: relative; z-index: 0`, a stacking context of its own, so an
 * in-flow popup drew under the next card whatever its z-index (the Call page "Listening to" bug).
 * The surface is opaque (`surfaceRaised`); its width follows the trigger and the options, between
 * `minWidth` and `maxWidth`, and it never leaves the viewport. On native it renders in the flow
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
  /** A fixed popover width; otherwise it sizes to its content between minWidth and maxWidth. */
  width?: number | undefined;
  /** Smallest width (default 220; never narrower than the trigger). */
  minWidth?: number | undefined;
  /** Largest width (default 420; never wider than the viewport). */
  maxWidth?: number | undefined;
  /** Rough height used to decide whether to flip above the trigger. */
  estimatedHeight?: number | undefined;
  /** Give focus back to the trigger on close (default true; never after a click outside). */
  returnFocusOnClose?: boolean | undefined;
  /** Receives the popup surface (tests, callers that measure it). */
  popRef?: RefObject<unknown> | undefined;
  /** Extra keys (arrows, Enter) for list popovers; Escape and Tab are handled here. */
  onKeyDown?: ((key: string, event: unknown) => void) | undefined;
  testID?: string | undefined;
};

type DomRect = { top: number; bottom: number; left: number; right: number; width: number };
type DomNode = {
  contains?: (n: unknown) => boolean;
  focus?: () => void;
  getBoundingClientRect?: () => DomRect;
  querySelector?: (selector: string) => DomNode | null;
};
type Placement = {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
};

/** Distance kept from the viewport edges. */
const EDGE = 12;
const Z = 1000;
const MAX_HEIGHT = 360;
const MIN_HEIGHT = 120;
const TRIGGER = "[data-popover-trigger] button, [data-popover-trigger] [tabindex]";

const useBrowserLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(Math.max(lo, hi), v));

/** Where the portalled popup goes, in viewport pixels (pure; exported for tests). */
export function placePopover(
  rect: DomRect,
  viewport: { width: number; height: number },
  opts: {
    dir: "ltr" | "rtl";
    align: "start" | "end";
    width?: number | undefined;
    minWidth: number;
    maxWidth: number;
    estimatedHeight: number;
  },
): Placement & { above: boolean } {
  const { width: vw, height: vh } = viewport;
  const widest = Math.max(160, vw - EDGE * 2);
  const maxWidth = Math.min(opts.width ?? opts.maxWidth, widest);
  const minWidth = Math.min(opts.width ?? Math.max(Math.ceil(rect.width), opts.minWidth), maxWidth);
  const below = vh - rect.bottom - space.xs - EDGE;
  const aboveRoom = rect.top - space.xs - EDGE;
  const above = below < Math.min(opts.estimatedHeight, MAX_HEIGHT) && aboveRoom > below;
  const out: Placement & { above: boolean } = {
    above,
    minWidth,
    maxWidth,
    maxHeight: clamp(above ? aboveRoom : below, MIN_HEIGHT, MAX_HEIGHT),
  };
  if (above) out.bottom = clamp(vh - rect.top + space.xs, EDGE, vh - EDGE);
  else out.top = clamp(rect.bottom + space.xs, EDGE, vh - EDGE);
  // Logical alignment: start in LTR and end in RTL hang from the trigger's left edge.
  if ((opts.dir === "rtl") === (opts.align === "end")) {
    out.left = clamp(rect.left, EDGE, vw - EDGE - minWidth);
    out.maxWidth = Math.max(minWidth, Math.min(maxWidth, vw - EDGE - out.left));
  } else {
    out.right = clamp(vw - rect.right, EDGE, vw - EDGE - minWidth);
    out.maxWidth = Math.max(minWidth, Math.min(maxWidth, vw - EDGE - out.right));
  }
  return out;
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
  minWidth = 220,
  maxWidth = 420,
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
  const popNode = useRef<unknown>(null);
  /** What had focus when the popover opened (the trigger), for the focus hand-back. */
  const opener = useRef<DomNode | null>(null);
  const outside = useRef(false);
  const wasOpen = useRef(false);
  const [place, setPlace] = useState<(Placement & { above: boolean }) | null>(null);

  const portal = Platform.OS === "web" && typeof document !== "undefined" && Boolean(document.body);

  const setPop = useCallback(
    (node: unknown) => {
      popNode.current = node;
      if (popRef) (popRef as { current: unknown }).current = node;
    },
    [popRef],
  );

  const measure = useCallback(() => {
    const rect = (wrapRef.current as DomNode | null)?.getBoundingClientRect?.();
    if (!rect) return;
    const win = (globalThis as { window?: { innerWidth?: number; innerHeight?: number } }).window;
    setPlace(
      placePopover(
        rect,
        {
          width: win?.innerWidth ?? windowDims.width,
          height: win?.innerHeight ?? windowDims.height,
        },
        { dir, align, width, minWidth, maxWidth, estimatedHeight },
      ),
    );
  }, [windowDims.width, windowDims.height, dir, align, width, minWidth, maxWidth, estimatedHeight]);

  // Place before paint on open, and follow the trigger while the page scrolls or resizes.
  useBrowserLayoutEffect(() => {
    if (!open) return;
    outside.current = false;
    if (Platform.OS === "web" && typeof document !== "undefined") {
      opener.current = ((document as { activeElement?: unknown }).activeElement ??
        null) as DomNode | null;
    }
    measure();
    const win = (
      globalThis as {
        window?: {
          addEventListener?: (t: string, f: () => void, o?: boolean) => void;
          removeEventListener?: (t: string, f: () => void, o?: boolean) => void;
        };
      }
    ).window;
    if (Platform.OS !== "web" || !win?.addEventListener) return;
    win.addEventListener("scroll", measure, true);
    win.addEventListener("resize", measure);
    return () => {
      win.removeEventListener?.("scroll", measure, true);
      win.removeEventListener?.("resize", measure);
    };
  }, [open, measure]);

  // Web: Escape anywhere, or a press outside both the trigger and the (portalled) popup, closes.
  useEffect(() => {
    if (!open || Platform.OS !== "web" || typeof document === "undefined") return;
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      outside.current = false;
      onClose();
    };
    const onDown = (e: Event) => {
      const wrap = wrapRef.current as DomNode | null;
      const pop = popNode.current as DomNode | null;
      if (!wrap?.contains && !pop?.contains) return;
      if (wrap?.contains?.(e.target) || pop?.contains?.(e.target)) return;
      outside.current = true;
      onClose();
    };
    document.addEventListener("keydown", onDocKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onDocKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open, onClose]);

  // Focus goes back to the trigger after Escape, Tab or a pick; never after a click outside.
  useEffect(() => {
    if (wasOpen.current && !open) {
      if (returnFocusOnClose && !outside.current) {
        const wrap = wrapRef.current as DomNode | null;
        (wrap?.querySelector?.(TRIGGER) ?? opener.current)?.focus?.();
      }
      outside.current = false;
      opener.current = null;
    }
    wasOpen.current = open;
  }, [open, returnFocusOnClose]);

  const fixed: ViewStyle | null = portal
    ? ({
        position: "fixed",
        zIndex: Z,
        direction: dir,
        ...(place?.top !== undefined ? { top: place.top } : {}),
        ...(place?.bottom !== undefined ? { bottom: place.bottom } : {}),
        ...(place?.left !== undefined ? { left: place.left } : {}),
        ...(place?.right !== undefined ? { right: place.right } : {}),
        ...(width !== undefined ? { width } : {}),
        minWidth: place?.minWidth ?? width ?? minWidth,
        maxWidth: place?.maxWidth ?? width ?? maxWidth,
        maxHeight: place?.maxHeight ?? MAX_HEIGHT,
        // Hidden until placed, so it never flashes at the corner of the page.
        ...(place ? {} : { visibility: "hidden" }),
      } as unknown as ViewStyle)
    : null;

  const popup = open ? (
    <View
      ref={setPop}
      testID={testID ? `${testID}-popover` : undefined}
      // "listbox" is a web ARIA role React Native's Role type does not list; RN-web passes it on.
      {...({ role, ...(Platform.OS === "web" ? { dir } : {}) } as object)}
      aria-label={accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      onKeyDown={(e: unknown) => {
        const key = keyOf(e);
        // Tab would leave the portalled popup for the end of the page: close and go back to
        // the trigger instead, so the next Tab continues from there.
        if (key === "Escape" || key === "Tab") {
          (e as { preventDefault?: () => void }).preventDefault?.();
          outside.current = false;
          onClose();
          return;
        }
        if (key) onKeyDown?.(key, e);
      }}
      style={[
        styles.pop,
        portal
          ? fixed
          : [
              place?.above ? styles.above : styles.below,
              align === "end" ? styles.alignEnd : styles.alignStart,
              { width: width ?? "100%", minWidth: width ?? minWidth, maxWidth: width ?? maxWidth },
            ],
        { backgroundColor: color.surfaceRaised, borderColor: color.borderStrong },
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
      {portal && popup ? createPortal(popup, document.body) : popup}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "relative" },
  raised: { zIndex: Z },
  pop: {
    position: "absolute",
    zIndex: Z,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: space.xs,
    gap: space.xs,
    maxHeight: MAX_HEIGHT,
    overflow: "hidden",
    elevation: 6,
  },
  below: { top: "100%", marginTop: space.xs },
  above: { bottom: "100%", marginBottom: space.xs },
  alignStart: { start: 0 },
  alignEnd: { end: 0 },
});
