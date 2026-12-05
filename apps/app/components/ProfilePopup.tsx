/**
 * The profile popup (owner, 21 Oct): opens from the person's name in the menu and shows who is
 * signed in, their company and plan, and the theme and language (one tap to change them).
 * UX2-07 (D-144): it is also the menu for the personal pages that left the sidebar: Settings
 * (⌘,), Account (on a server), the Setup guide and the keyboard shortcuts, with Sign out apart
 * under a divider. Without an account it shows the menu alone.
 */
import {
  Badge,
  Icon,
  LRI,
  minTouchTarget,
  PDI,
  radius,
  space,
  Text,
  useDirection,
  useGlassStyle,
  useTheme,
} from "@sotto/ui";
import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { Animated, Easing, Modal, Platform, Pressable, StyleSheet, View } from "react-native";
import { scrollToAnchor } from "../lib/anchor";
import { cloudOrigin, signOut } from "../lib/cloud";
import { desktop } from "../lib/desktop";
import { useI18n } from "../lib/locale";
import { paletteKeys, settingsKeys, shortcutKeys } from "../lib/platform";
import { usePrefs } from "../lib/prefs";
import { useCloud } from "../lib/useCloud";

const hovered = (state: object) => (state as { hovered?: boolean }).hovered === true;

export function ProfilePopup({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { color, card } = useTheme();
  const glass = useGlassStyle({ elevated: true });
  const { t, locale } = useI18n();
  const rtl = useDirection() === "rtl";
  const prefs = usePrefs();
  const router = useRouter();
  const cloud = useCloud();
  const shown = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!open) return;
    shown.setValue(0);
    Animated.timing(shown, {
      toValue: 1,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  }, [open, shown]);
  const signedIn = cloud.status === "signed_in";
  const go = (href: "/settings" | "/settings#appearance" | "/account" | "/setup") => {
    onClose();
    router.push(href);
    scrollToAnchor(href);
  };
  // ⌘K works in any browser; the call shortcuts belong to the desktop app. Phones have neither.
  const keys = shortcutKeys();
  const shortcuts: [string, string][] =
    Platform.OS !== "web"
      ? []
      : [
          [t("palette.open"), paletteKeys()],
          [t("nav.settings"), settingsKeys()],
          ...(desktop()
            ? ([
                [t("profile.key.listen"), keys.listen],
                [t("profile.key.copy"), keys.copy],
                [t("profile.key.mini"), keys.mini],
              ] as [string, string][])
            : []),
        ];
  const me = signedIn ? cloud.me : null;
  const rows: [string, string][] = me
    ? [
        [t("profile.email"), me.user.email],
        [t("profile.role"), t(`role.short.${me.user.role}`)],
        ...(me.company
          ? ([
              [t("profile.company"), me.company.name],
              [t("profile.seats"), `${me.company.seats_used} / ${me.company.seats}`],
            ] as [string, string][])
          : []),
      ]
    : [];
  const menu: { href: "/settings" | "/account" | "/setup"; label: string; testID: string }[] = [
    { href: "/settings", label: t("nav.settings"), testID: "profile-settings" },
    ...(cloudOrigin()
      ? [{ href: "/account" as const, label: t("nav.account"), testID: "profile-account" }]
      : []),
    { href: "/setup", label: t("profile.setup"), testID: "profile-setup" },
  ];
  const chevron = (
    // The chevron glyph points down: turn it toward the end of the line.
    <View style={{ transform: [{ rotate: rtl ? "90deg" : "-90deg" }] }}>
      <Icon name="chevron" size={14} color={color.textMuted} />
    </View>
  );
  return (
    <Modal transparent visible={open} onRequestClose={onClose} animationType="none">
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityLabel={t("nav.close")}
        accessibilityRole="button"
      />
      <Animated.View
        testID="profile-popup"
        accessibilityViewIsModal
        style={[
          styles.sheet,
          // Next to the profile button: the sidebar is on the right in Arabic.
          rtl ? { right: space.lg } : { left: space.lg },
          glass,
          {
            opacity: shown,
            transform: [
              { translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) },
              { scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
            ],
          },
        ]}
      >
        {me ? (
          <>
            <View style={styles.head}>
              <View style={[styles.avatar, { backgroundColor: card.answer.fill }]}>
                <Text variant="heading" weight="semibold" color={card.answer.text}>
                  {me.user.name.slice(0, 1).toUpperCase()}
                </Text>
              </View>
              <View style={styles.flex}>
                <Text variant="heading" weight="semibold" numberOfLines={1}>
                  {me.user.name}
                </Text>
                {me.company ? (
                  <Badge
                    label={t(`home.plan.${me.company.status}`)}
                    tone={me.company.status === "active" ? "answer" : "question"}
                  />
                ) : null}
              </View>
            </View>
            {rows.map(([k, v]) => (
              <View key={k} style={[styles.row, { borderTopColor: color.border }]}>
                <Text variant="label" tone="muted">
                  {k}
                </Text>
                <Text variant="label" weight="medium" numberOfLines={1} style={styles.value}>
                  {v}
                </Text>
              </View>
            ))}
          </>
        ) : null}
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`${t("settings.appearance")}: ${t(`settings.theme.${prefs.theme}`)} · ${t(`lang.${locale}`)}`}
          onPress={() => go("/settings#appearance")}
          testID="profile-appearance"
          style={(state) => [
            styles.row,
            styles.linkRow,
            { borderTopColor: color.border },
            hovered(state) ? { backgroundColor: color.surfaceSunken } : null,
          ]}
        >
          <Text variant="label" tone="muted">
            {t("settings.appearance")}
          </Text>
          <View style={styles.end}>
            <Text variant="label" weight="medium" numberOfLines={1} style={styles.value}>
              {`${t(`settings.theme.${prefs.theme}`)} · ${t(`lang.${locale}`)}`}
            </Text>
            {chevron}
          </View>
        </Pressable>
        {menu.map((item) => (
          <Pressable
            key={item.href}
            accessibilityRole="link"
            onPress={() => go(item.href)}
            testID={item.testID}
            style={(state) => [
              styles.row,
              styles.linkRow,
              { borderTopColor: color.border },
              hovered(state) ? { backgroundColor: color.surfaceSunken } : null,
            ]}
          >
            <Text variant="label" weight="medium">
              {item.label}
            </Text>
            {chevron}
          </Pressable>
        ))}
        {shortcuts.length > 0 ? (
          <View
            testID="profile-shortcuts"
            style={[styles.section, { borderTopColor: color.border }]}
          >
            <Text variant="label" weight="semibold" accessibilityRole="header">
              {t("profile.shortcuts")}
            </Text>
            {shortcuts.map(([label, combo]) => (
              <View key={label} style={styles.keyRow}>
                <Text variant="label" tone="muted" style={styles.flexText}>
                  {label}
                </Text>
                <View style={[styles.keycap, { borderColor: color.border }]}>
                  <Text variant="label" tone="muted">{`${LRI}${combo}${PDI}`}</Text>
                </View>
              </View>
            ))}
          </View>
        ) : null}
        {signedIn ? (
          <>
            <View
              testID="profile-signout-divider"
              style={[styles.divider, { backgroundColor: color.border }]}
            />
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                onClose();
                void signOut();
              }}
              testID="profile-signout"
              style={(state) => [
                styles.signOut,
                hovered(state) || state.pressed ? { backgroundColor: color.surfaceSunken } : null,
              ]}
            >
              <Text variant="secondary" weight="medium" color={color.danger}>
                {t("profile.signOut")}
              </Text>
            </Pressable>
          </>
        ) : null}
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: StyleSheet.absoluteFill,
  sheet: {
    position: "absolute",
    bottom: space.xxxl + space.xl,
    width: 320,
    maxWidth: "92%",
    padding: space.lg,
    gap: space.sm,
    borderRadius: radius.sheet,
  },
  head: { flexDirection: "row", alignItems: "center", gap: space.md, marginBottom: space.sm },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  flex: { flex: 1, minWidth: 0, gap: space.xs, alignItems: "flex-start" },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: space.md,
    paddingTop: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  value: { flexShrink: 1, textAlign: "right" },
  linkRow: {
    alignItems: "center",
    paddingBottom: space.xs,
    marginHorizontal: -space.sm,
    paddingHorizontal: space.sm,
    borderRadius: radius.md,
  },
  end: { flexDirection: "row", alignItems: "center", gap: space.xs, flexShrink: 1 },
  section: { gap: space.xs, paddingTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth },
  keyRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  flexText: { flex: 1, minWidth: 0 },
  keycap: {
    paddingHorizontal: space.xs + 2,
    paddingVertical: 1,
    borderWidth: 1,
    borderRadius: radius.sm,
  },
  divider: { height: StyleSheet.hairlineWidth, marginTop: space.xs },
  // Sign out stands apart: a full-width row in the danger colour, not one button among others.
  signOut: {
    minHeight: minTouchTarget,
    justifyContent: "center",
    marginHorizontal: -space.sm,
    paddingHorizontal: space.sm,
    borderRadius: radius.lg,
  },
});
