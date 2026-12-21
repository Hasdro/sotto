import { IBMPlexSansArabic_400Regular } from "@expo-google-fonts/ibm-plex-sans-arabic/400Regular";
import { IBMPlexSansArabic_500Medium } from "@expo-google-fonts/ibm-plex-sans-arabic/500Medium";
import { IBMPlexSansArabic_600SemiBold } from "@expo-google-fonts/ibm-plex-sans-arabic/600SemiBold";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { CollapsibleUserProvider, UIProvider, useTheme } from "@sotto/ui";
import { useFonts } from "expo-font";
import { Slot, usePathname, useRouter } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { AccessGate } from "../components/AccessGate";
import { AppShell } from "../components/AppShell";
import { SafeBoundary } from "../components/SafeBoundary";
import { CallSessionProvider } from "../features/call/CallSessionProvider";
import { EscalationStoreProvider } from "../features/escalations/store";
import { desktop } from "../lib/desktop";
import { LocaleProvider, useI18n } from "../lib/locale";
import { usePrefs } from "../lib/prefs";
import { RoleProvider } from "../lib/role";
import { isBareRoute } from "../lib/routes";
import { useCloud } from "../lib/useCloud";

export default function RootLayout() {
  // Font keys must match packages/ui fontFamily + arabicFontFamily (DESIGN-SYSTEM §3.3, D-041).
  const [loaded, error] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    IBMPlexSansArabic_400Regular,
    IBMPlexSansArabic_500Medium,
    IBMPlexSansArabic_600SemiBold,
  });
  if (!loaded && !error) return null;
  return (
    <LocaleProvider>
      <RoleProvider>
        <EscalationStoreProvider>
          <Root />
        </EscalationStoreProvider>
      </RoleProvider>
    </LocaleProvider>
  );
}

function Root() {
  const { dir } = useI18n();
  const { theme } = usePrefs();
  return (
    <UIProvider direction={dir} scheme={theme === "system" ? null : theme}>
      <CollapsibleScope>
        <Themed dir={dir} />
      </CollapsibleScope>
    </UIProvider>
  );
}

/** D-163: collapsible sections remember their state per signed-in user ("anon" signed out). */
function CollapsibleScope({ children }: { children: ReactNode }) {
  const cloud = useCloud();
  const userId = cloud.status === "signed_in" ? cloud.me.user.id : null;
  return <CollapsibleUserProvider userId={userId}>{children}</CollapsibleUserProvider>;
}

function Themed({ dir }: { dir: "ltr" | "rtl" }) {
  const { color } = useTheme();
  // The desktop mini window shows the main window's card: no menu, no sign-in, no call of its own.
  // The password-reset page (UX-39r) is opened signed out, from the reset email.
  const pathname = usePathname();
  const router = useRouter();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const routerRef = useRef(router);
  routerRef.current = router;
  const bare = isBareRoute(pathname);
  useEffect(() => {
    // UX2-02: the mini window must never take the main window's recovery route (/call).
    if (isBareRoute(pathnameRef.current)) return;
    const take = desktop()?.takeRecoveryState;
    if (!take) return;
    let cancelled = false;
    void take()
      .then((rec) => {
        if (cancelled || !rec?.route || !rec.route.startsWith("/")) return;
        if (Date.now() - rec.savedAt > 120_000) return;
        if (rec.route !== pathnameRef.current) routerRef.current.replace(rec.route as never);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <View
      // react-native-web reads `dir` to resolve start/end in inline styles; native uses `direction`.
      {...(Platform.OS === "web" ? { dir } : {})}
      style={[styles.root, { direction: dir, backgroundColor: color.background }]}
    >
      <StatusBar style="auto" />
      {bare ? (
        <SafeBoundary name="screen" key={pathname} resetKey={pathname}>
          <Slot />
        </SafeBoundary>
      ) : (
        <SafeBoundary name="app.root">
          <AccessGate>
            <CallSessionProvider>
              <AppShell>
                <SafeBoundary name="screen" key={pathname} resetKey={pathname}>
                  <Slot />
                </SafeBoundary>
              </AppShell>
            </CallSessionProvider>
          </AccessGate>
        </SafeBoundary>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ root: { flex: 1 } });
