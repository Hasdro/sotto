import type { CallBundle } from "@sotto/engine";
import {
  Badge,
  Button,
  radius,
  SegmentedControl,
  Sheet,
  space,
  Text,
  TextField,
  useTheme,
} from "@sotto/ui";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useFeature } from "../../components/FeatureGate";
import { refreshCloud } from "../../lib/cloud";
import { useI18n } from "../../lib/locale";
import { useCloud } from "../../lib/useCloud";
import { bootstrapApi } from "../bootstrap/api";
import {
  type CompanyDnaFields,
  DNA_FIELD_META,
  DNA_UI,
  type DnaEditableKey,
  dnaFieldsHaveOverflow,
  draftCompanyDna,
  EMPTY_DNA_FIELDS,
  fetchCompanyDna,
  localizeDnaError,
  normalizeDnaFields,
  saveCompanyDna,
} from "./dna";

type Status = { kind: "idle" } | { kind: "saved" } | { kind: "error"; message: string };

export function Knowledge() {
  const { color } = useTheme();
  const { locale } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const cloud = useCloud();
  const aiFeature = useFeature("ai_knowledge");
  const rtl = locale === "ar";
  const textAlign = rtl ? "right" : "left";

  const signedIn = cloud.status === "signed_in";
  const isAdmin = cloud.status === "signed_in" ? cloud.me.user.role === "admin" : false;
  const bundle = cloud.status === "signed_in" ? cloud.bundle : null;
  const seededDna = bundle?.company.dna_fields;
  const hasSeededDna = Boolean(seededDna);

  const [fields, setFields] = useState<CompanyDnaFields>(() =>
    seededDna ? normalizeDnaFields(seededDna) : EMPTY_DNA_FIELDS,
  );
  const [serverAiOn, setServerAiOn] = useState<boolean>(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  // Auto-fill Sheet state
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sourceMode, setSourceMode] = useState<"website" | "paste">("website");
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [pitchText, setPitchText] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Partial<Record<DnaEditableKey, string>> | null>(null);

  useEffect(() => {
    if (!signedIn || !isAdmin) return;
    let live = true;
    fetchCompanyDna()
      .then((res) => {
        if (!live) return;
        setServerAiOn(res.ai_knowledge !== false);
        setFields(res.dna_fields);
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (!hasSeededDna) {
          const lang = localeRef.current;
          setStatus({
            kind: "error",
            message: localizeDnaError(err, DNA_UI.loadError[lang], lang),
          });
        }
      });
    return () => {
      live = false;
    };
  }, [signedIn, isAdmin, hasSeededDna]);

  const setField = (key: keyof CompanyDnaFields, val: string) => {
    setFields((prev) => ({ ...prev, [key]: val }));
    if (status.kind !== "idle") setStatus({ kind: "idle" });
  };

  const handleSave = async () => {
    if (busy) return;
    if (dnaFieldsHaveOverflow(fields)) {
      setStatus({ kind: "error", message: DNA_UI.tooLongError[locale] });
      return;
    }
    setBusy(true);
    setStatus({ kind: "idle" });
    try {
      const saved = await saveCompanyDna(fields);
      setServerAiOn(saved.ai_knowledge !== false);
      setFields(saved.dna_fields);
      setStatus({ kind: "saved" });
      await refreshCloud().catch(() => undefined);
    } catch (e) {
      setStatus({ kind: "error", message: localizeDnaError(e, DNA_UI.saveError[locale], locale) });
    } finally {
      setBusy(false);
    }
  };

  const handleDraftPreview = async () => {
    if (drafting) return;
    setDraftError(null);
    const trimmedUrl = websiteUrl.trim();
    const trimmedPitch = pitchText.trim();
    if (sourceMode === "website" && !trimmedUrl) {
      setDraftError(DNA_UI.sourceRequiredError[locale]);
      return;
    }
    if (sourceMode === "paste" && !trimmedPitch) {
      setDraftError(DNA_UI.sourceRequiredError[locale]);
      return;
    }
    setDrafting(true);
    try {
      let material = trimmedPitch;
      if (sourceMode === "website") {
        const fetched = await bootstrapApi.material({ source: "website", url: trimmedUrl });
        material = fetched.text;
      }
      const drafted = await draftCompanyDna({
        bundle: (bundle as CallBundle | null) ?? null,
        source: sourceMode,
        text: material,
      });
      setPreview(drafted);
    } catch (e) {
      setDraftError(localizeDnaError(e, DNA_UI.fetchError[locale], locale));
    } finally {
      setDrafting(false);
    }
  };

  const handleApplyPreview = () => {
    if (!preview) return;
    setFields((prev) => {
      const next = { ...prev };
      for (const { key } of DNA_FIELD_META) {
        const candidate = preview[key];
        if (typeof candidate === "string" && candidate.trim()) {
          next[key] = candidate;
        }
      }
      return next;
    });
    setStatus({ kind: "idle" });
    setSheetOpen(false);
  };

  if (!signedIn) {
    return (
      <View style={styles.box} testID="settings-knowledge">
        <Text variant="secondary" tone="muted" style={{ textAlign }}>
          {DNA_UI.signInRequired[locale]}
        </Text>
      </View>
    );
  }

  if (!isAdmin) {
    return (
      <View style={styles.box} testID="settings-knowledge">
        <Text variant="secondary" tone="muted" testID="dna-admin-only" style={{ textAlign }}>
          {DNA_UI.adminOnlyError[locale]}
        </Text>
      </View>
    );
  }

  if (aiFeature.state !== "available" || !serverAiOn) {
    return (
      <View style={styles.box} testID="settings-knowledge">
        <Text variant="secondary" tone="muted" testID="dna-disabled" style={{ textAlign }}>
          {DNA_UI.aiDisabledBanner[locale]}
        </Text>
      </View>
    );
  }

  const hasLegacy = fields.legacy_migrated_context.trim().length > 0;

  return (
    <View style={styles.box} testID="settings-knowledge">
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <Text variant="label" weight="semibold" style={{ textAlign }}>
            {DNA_UI.heading[locale]}
          </Text>
          <Text variant="secondary" tone="muted" style={{ textAlign }}>
            {DNA_UI.subtitle[locale]}
          </Text>
        </View>
        <Button
          testID="dna-autofill-open"
          variant="secondary"
          size="md"
          label={DNA_UI.autofillButton[locale]}
          onPress={() => {
            setDraftError(null);
            setSheetOpen(true);
          }}
        />
      </View>

      {hasLegacy ? (
        <View
          testID="dna-legacy-banner"
          style={[
            styles.legacyBanner,
            {
              backgroundColor: color.surfaceSunken,
              borderColor: color.border,
            },
          ]}
        >
          <View style={styles.legacyHead}>
            <Badge label={DNA_UI.legacyBadge[locale]} tone="primary" />
            <Button
              testID="dna-legacy-clear"
              variant="ghost"
              size="md"
              label={DNA_UI.legacyClear[locale]}
              onPress={() => setField("legacy_migrated_context", "")}
            />
          </View>
          <Text variant="secondary" tone="muted" style={{ textAlign }}>
            {DNA_UI.legacyTitle[locale]}
          </Text>
          <TextField
            testID="dna-legacy-input"
            multiline
            numberOfLines={3}
            height={78}
            value={fields.legacy_migrated_context}
            onChangeText={(v) => setField("legacy_migrated_context", v)}
          />
        </View>
      ) : null}

      <View style={styles.fieldsCol}>
        {DNA_FIELD_META.map((meta) => (
          <View key={meta.key} style={styles.fieldGroup}>
            <TextField
              testID={`dna-field-${meta.key}`}
              label={meta.label[locale]}
              placeholder={meta.placeholder[locale]}
              multiline={meta.multiline}
              numberOfLines={meta.multiline ? 3 : 1}
              height={meta.multiline ? 78 : undefined}
              value={fields[meta.key]}
              onChangeText={(v) => setField(meta.key, v)}
            />
            {meta.hint ? (
              <Text variant="secondary" tone="muted" style={{ textAlign }}>
                {meta.hint[locale]}
              </Text>
            ) : null}
          </View>
        ))}
      </View>

      <View style={styles.actionsRow}>
        <Button
          testID="dna-save"
          variant="primary"
          size="md"
          disabled={busy}
          label={busy ? DNA_UI.savingButton[locale] : DNA_UI.saveButton[locale]}
          onPress={() => void handleSave()}
        />
        {status.kind === "saved" ? (
          <Text variant="secondary" tone="positive" testID="dna-saved-msg">
            {DNA_UI.saved[locale]}
          </Text>
        ) : status.kind === "error" ? (
          <Text variant="secondary" tone="danger" testID="dna-error-msg">
            {status.message}
          </Text>
        ) : null}
      </View>

      <Sheet
        open={sheetOpen}
        testID="dna-autofill-sheet"
        title={DNA_UI.sheetTitle[locale]}
        closeLabel={DNA_UI.closeButton[locale]}
        onClose={() => setSheetOpen(false)}
        footer={
          <View style={styles.sheetFooter}>
            <Button
              variant="ghost"
              size="md"
              label={DNA_UI.closeButton[locale]}
              onPress={() => setSheetOpen(false)}
            />
            {preview ? (
              <Button
                testID="dna-autofill-apply"
                variant="primary"
                size="md"
                label={DNA_UI.applyButton[locale]}
                onPress={handleApplyPreview}
              />
            ) : null}
          </View>
        }
      >
        <View style={styles.sheetBody}>
          <SegmentedControl
            testID="dna-autofill-source-tabs"
            accessibilityLabel={DNA_UI.sourceSwitchLabel[locale]}
            value={sourceMode}
            onChange={setSourceMode}
            options={[
              { value: "website", label: DNA_UI.sourceWebsite[locale] },
              { value: "paste", label: DNA_UI.sourcePitch[locale] },
            ]}
          />

          {sourceMode === "website" ? (
            <TextField
              testID="dna-autofill-url"
              label={DNA_UI.urlLabel[locale]}
              placeholder={DNA_UI.urlPlaceholder[locale]}
              value={websiteUrl}
              onChangeText={setWebsiteUrl}
              autoCapitalize="none"
            />
          ) : (
            <TextField
              testID="dna-autofill-pitch"
              label={DNA_UI.pitchLabel[locale]}
              placeholder={DNA_UI.pitchPlaceholder[locale]}
              multiline
              numberOfLines={5}
              height={110}
              value={pitchText}
              onChangeText={setPitchText}
            />
          )}

          <Button
            testID="dna-autofill-generate"
            variant="secondary"
            size="md"
            disabled={drafting}
            label={drafting ? DNA_UI.draftingButton[locale] : DNA_UI.draftButton[locale]}
            onPress={() => void handleDraftPreview()}
          />

          {draftError ? (
            <Text variant="secondary" tone="danger" testID="dna-autofill-error">
              {draftError}
            </Text>
          ) : null}

          {preview ? (
            <View
              testID="dna-autofill-preview"
              style={[
                styles.previewBox,
                { backgroundColor: color.surfaceSunken, borderColor: color.border },
              ]}
            >
              <Text variant="secondary" tone="muted" style={{ textAlign }}>
                {DNA_UI.previewNotice[locale]}
              </Text>
              {DNA_FIELD_META.map((meta) => {
                const val = preview[meta.key];
                if (!val) return null;
                return (
                  <View key={meta.key} style={styles.previewRow}>
                    <Text variant="secondary" weight="semibold" style={{ textAlign }}>
                      {meta.label[locale]}
                    </Text>
                    <Text variant="secondary" style={{ textAlign }}>
                      {val}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    gap: space.md,
    maxWidth: 720,
    width: "100%",
  },
  headerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  headerText: {
    flex: 1,
    minWidth: 220,
    gap: space.xs,
  },
  legacyBanner: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  legacyHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
  },
  fieldsCol: {
    gap: space.md,
  },
  fieldGroup: {
    gap: space.xs,
  },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space.md,
  },
  sheetBody: {
    gap: space.md,
  },
  previewBox: {
    borderWidth: 1,
    borderRadius: radius.md,
    padding: space.md,
    gap: space.sm,
  },
  previewRow: {
    gap: 2,
  },
  sheetFooter: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: space.sm,
  },
});
