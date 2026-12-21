/**
 * Admin › Company defaults › Card release (D-165): self-contained setting for choosing whether
 * live suggestion cards wait for the agent's "Got it" tick or auto-release after a timer.
 */
import { Button, Divider, SegmentedControl, space, Text, TextField } from "@sotto/ui";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { api } from "../../lib/server";
import { useCardsText } from "./strings";

export type CardReleaseMode = "got_it" | "timeout";

export const DEFAULT_CARD_RELEASE: CardReleaseMode = "got_it";
export const DEFAULT_CARD_RELEASE_SECONDS = 30;
export const MIN_CARD_RELEASE_SECONDS = 10;
export const MAX_CARD_RELEASE_SECONDS = 120;

type SettingsPayload = {
  card_release?: string;
  card_release_seconds?: number;
};

type SettingsResponse = {
  settings?: SettingsPayload;
};

const ARABIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

function normalizeDigits(raw: string): string {
  return raw.replace(/[٠-٩]/g, (ch) => String(ARABIC_DIGITS.indexOf(ch)));
}

/** Parses a whole number of seconds in [10, 120], or null if invalid. */
export function parseCardReleaseSeconds(raw: string): number | null {
  const clean = normalizeDigits(raw).trim();
  if (!/^\d+$/.test(clean)) return null;
  const n = Number.parseInt(clean, 10);
  if (n < MIN_CARD_RELEASE_SECONDS || n > MAX_CARD_RELEASE_SECONDS) return null;
  return n;
}

function normalizeMode(raw: unknown): CardReleaseMode | null {
  return raw === "got_it" || raw === "timeout" ? raw : null;
}

function normalizeSeconds(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  if (raw < MIN_CARD_RELEASE_SECONDS || raw > MAX_CARD_RELEASE_SECONDS) return null;
  return raw;
}

export function CardReleaseSetting() {
  const tc = useCardsText();
  const [mode, setMode] = useState<CardReleaseMode>(DEFAULT_CARD_RELEASE);
  const [secondsText, setSecondsText] = useState(String(DEFAULT_CARD_RELEASE_SECONDS));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(false);
  const serverBackedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    api<SettingsResponse>("/api/company/settings")
      .then((res) => {
        if (!mountedRef.current) return;
        serverBackedRef.current = true;
        const nextMode = normalizeMode(res?.settings?.card_release);
        if (nextMode) setMode(nextMode);
        const nextSeconds = normalizeSeconds(res?.settings?.card_release_seconds);
        if (nextSeconds !== null) setSecondsText(String(nextSeconds));
      })
      .catch(() => {
        // Offline / no server: fall back cleanly to local state.
      });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const parsedSeconds = parseCardReleaseSeconds(secondsText);
  const secondsValid = parsedSeconds !== null;

  const onChangeMode = (next: CardReleaseMode) => {
    if (next === mode) return;
    setMode(next);
    setSaved(false);
    setError(false);
    if (!serverBackedRef.current) {
      setSaved(true);
      return;
    }
    setSaving(true);
    api<SettingsResponse>("/api/company/settings", {
      method: "PUT",
      body: { card_release: next },
    })
      .then((res) => {
        if (!mountedRef.current) return;
        const confirmedMode = normalizeMode(res?.settings?.card_release);
        if (confirmedMode) setMode(confirmedMode);
        const confirmedSeconds = normalizeSeconds(res?.settings?.card_release_seconds);
        if (confirmedSeconds !== null) setSecondsText(String(confirmedSeconds));
        setSaved(true);
        setError(false);
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setError(true);
        setSaved(false);
      })
      .finally(() => {
        if (mountedRef.current) setSaving(false);
      });
  };

  const onSaveSeconds = () => {
    if (parsedSeconds === null || saving) return;
    setSaved(false);
    setError(false);
    if (!serverBackedRef.current) {
      setSecondsText(String(parsedSeconds));
      setSaved(true);
      return;
    }
    setSaving(true);
    api<SettingsResponse>("/api/company/settings", {
      method: "PUT",
      body: { card_release: "timeout", card_release_seconds: parsedSeconds },
    })
      .then((res) => {
        if (!mountedRef.current) return;
        const confirmedMode = normalizeMode(res?.settings?.card_release);
        if (confirmedMode) setMode(confirmedMode);
        const confirmedSeconds = normalizeSeconds(res?.settings?.card_release_seconds);
        setSecondsText(String(confirmedSeconds ?? parsedSeconds));
        setSaved(true);
        setError(false);
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setError(true);
        setSaved(false);
      })
      .finally(() => {
        if (mountedRef.current) setSaving(false);
      });
  };

  return (
    <>
      <Divider />
      <View style={styles.field} testID="card-release-setting">
        <Text variant="body" weight="medium">
          {tc("release.title")}
        </Text>
        <Text variant="label" tone="muted">
          {tc("release.hint")}
        </Text>
        <SegmentedControl<CardReleaseMode>
          testID="card-release-mode"
          accessibilityLabel={tc("release.title")}
          options={[
            { value: "got_it", label: tc("release.gotIt") },
            { value: "timeout", label: tc("release.timeout") },
          ]}
          value={mode}
          onChange={onChangeMode}
        />
        <Text variant="label" tone="muted" testID="card-release-mode-hint">
          {tc(mode === "got_it" ? "release.gotItHint" : "release.timeoutHint")}
        </Text>
        {mode === "timeout" ? (
          <View style={styles.secondsWrap}>
            <TextField
              testID="card-release-seconds"
              label={tc("release.secondsLabel")}
              value={secondsText}
              onChangeText={(v) => {
                setSecondsText(v);
                setSaved(false);
                setError(false);
              }}
              keyboardType="number-pad"
              inputMode="numeric"
              maxLength={4}
            />
            <Text
              variant="label"
              tone={secondsValid ? "muted" : "danger"}
              testID={secondsValid ? "card-release-seconds-hint" : "card-release-seconds-error"}
              {...(secondsValid ? {} : { accessibilityLiveRegion: "polite" as const })}
            >
              {secondsValid ? tc("release.secondsHint") : tc("release.secondsError")}
            </Text>
            <Button
              testID="card-release-save"
              label={tc("release.save")}
              disabled={!secondsValid || saving}
              busy={saving}
              onPress={onSaveSeconds}
            />
          </View>
        ) : null}
        {saved ? (
          <Text
            variant="label"
            tone="success"
            accessibilityLiveRegion="polite"
            testID="card-release-saved"
          >
            {tc("release.saved")}
          </Text>
        ) : null}
        {error ? (
          <Text
            variant="label"
            tone="danger"
            accessibilityLiveRegion="polite"
            testID="card-release-error"
          >
            {tc("release.error")}
          </Text>
        ) : null}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.sm, paddingVertical: space.md },
  secondsWrap: { gap: space.sm, paddingTop: space.xs },
});
