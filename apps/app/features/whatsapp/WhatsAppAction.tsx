/**
 * Post-call WhatsApp action (T-065, R12, D-033). Self-contained, for the post-call panel owned by
 * the zoho-actions stream. Only the organisation's approved templates; the agent fills the
 * parameters (the customer's name is prefilled), sees the exact preview and confirms. Free-form
 * text is not offered: Gallabox gives no reliable 24-hour-window signal.
 *
 * `compact` (post-call wizard, D-155): template picker (a dropdown past four), the phone as a
 * chip (Change reveals the field), the filled message, and the name and template values under
 * "Edit fields" (open by default while a value is missing). Same Preview → Confirm and send flow,
 * so nothing is sent without that click (R12).
 */
import {
  Button,
  Collapsible,
  Dropdown,
  LtrRun,
  Panel,
  radius,
  SegmentedControl,
  Stack,
  space,
  Text,
  TextField,
  useTheme,
} from "@sotto/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { FeatureOff, useFeature } from "../../components/FeatureGate";
import { useAttachedFor } from "../crm/attached";
import { newIdempotencyKey } from "../email/api";
import {
  allowedTemplates,
  fieldsOf,
  fillBody,
  keyOf,
  type Message,
  nameSource,
  nameValue,
  type Preview,
  prefill,
  previewWhatsApp,
  sendWhatsApp,
  type Template,
} from "./api";
import { useWhatsAppText } from "./strings";

export type WhatsAppActionProps = {
  callId: string | null;
  /** Prefills; the attached Zoho record fills whatever is not given. */
  customer?: { name?: string; phone?: string };
  /** A follow-up plan step (INT-08, INT-09): the template to start from and the step's key. */
  preset?: { template?: string; language?: string; values?: Record<string, string> } | null;
  idempotencyKey?: string;
  /** Only these categories are offered (meeting reminders: UTILITY). */
  categories?: string[];
  onSent?: (preview: Preview) => void;
  /** Reports the chosen template (the follow-up plan prepares its WhatsApp step from it). */
  onChoose?: (message: Message | null) => void;
  /** The post-call wizard's tight card (D-155). */
  compact?: boolean;
};

type Step =
  | { kind: "compose"; error?: string }
  | { kind: "preview"; preview: Preview; key: string; error?: string }
  | { kind: "sending"; preview: Preview; key: string }
  | { kind: "sent"; preview: Preview; duplicate: boolean };

const errorOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function WhatsAppAction(props: WhatsAppActionProps) {
  const effective = useFeature("whatsapp");
  if (effective.state === "no_permission") return null;
  if (effective.state !== "available")
    return <FeatureOff feature="whatsapp" effective={effective} />;
  return <Composer {...props} />;
}

function Composer({
  callId,
  customer,
  preset,
  idempotencyKey,
  categories,
  onSent,
  onChoose,
  compact = false,
}: WhatsAppActionProps) {
  const t = useWhatsAppText();
  const { color } = useTheme();
  const [editPhone, setEditPhone] = useState(false);
  const attached = useAttachedFor(callId); // SAFE-001: never another call's contact
  const person = attached.kind === "attached" ? attached.brief.person : null;
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [picked, setPicked] = useState("");
  const [name, setName] = useState(customer?.name ?? person?.name ?? "");
  const [phone, setPhone] = useState(customer?.phone ?? person?.phone ?? "");
  const [values, setValues] = useState<Record<string, string>>({});
  const [step, setStep] = useState<Step>({ kind: "compose" });
  const nameNow = useRef(name);
  nameNow.current = name;
  // Read once at load (plan steps): kept in a ref so loading runs once per composer.
  const start = useRef({ preset, categories });

  useEffect(() => {
    const { preset, categories } = start.current;
    allowedTemplates()
      .then((r) => {
        const list = categories
          ? r.templates.filter((x) => categories.includes(x.category.toUpperCase()))
          : r.templates;
        setTemplates(list);
        const first =
          list.find((x) => x.name === preset?.template && x.language === preset?.language) ??
          list[0];
        if (first) {
          setPicked(keyOf(first));
          setValues({ ...prefill(first, { name: nameNow.current }), ...(preset?.values ?? {}) });
        }
      })
      .catch((e) => {
        setTemplates([]);
        setStep({ kind: "compose", error: errorOf(e) });
      });
  }, []);

  const template = useMemo(
    () => templates?.find((x) => keyOf(x) === picked) ?? null,
    [templates, picked],
  );
  // A newly picked template starts from its own prefills (the customer's first name).
  const choose = (list: Template[], key: string) => {
    setPicked(key);
    const next = list.find((x) => keyOf(x) === key);
    setValues(next ? prefill(next, { name }) : {});
  };

  const fields = useMemo(() => (template ? fieldsOf(template) : []), [template]);
  // UX-011: the customer's name is asked once; it fills {{name}} (or a mapped name parameter).
  const named = fields.filter((p) => nameSource(p) !== null);
  const asked = fields.filter((p) => nameSource(p) === null);
  const filledValues = useMemo(() => {
    const out = { ...values };
    for (const p of fields) if (nameSource(p)) out[p.name] = nameValue(p, name);
    return out;
  }, [fields, values, name]);
  const message: Message | null = useMemo(
    () =>
      template
        ? {
            template: template.name,
            language: template.language,
            recipient: { name: name.trim(), phone },
            values: filledValues,
          }
        : null,
    [template, name, phone, filledValues],
  );
  const filled = fields.every((p) => filledValues[p.name]?.trim());
  // The follow-up plan prepares its WhatsApp step from the chosen template (INT-08).
  useEffect(() => {
    onChoose?.(message);
  }, [message, onChoose]);

  if (templates === null) return null;
  const preview = () => {
    if (!message) return;
    previewWhatsApp(message)
      .then((p) =>
        setStep({
          kind: "preview",
          preview: p,
          key: idempotencyKey ?? newIdempotencyKey(`${callId ?? "call"}-wa`),
        }),
      )
      .catch((e) => setStep({ kind: "compose", error: errorOf(e) }));
  };
  const confirm = (p: Preview, key: string) => {
    if (!message) return;
    setStep({ kind: "sending", preview: p, key });
    sendWhatsApp(message, key)
      .then((r) => {
        setStep({ kind: "sent", preview: p, duplicate: r.duplicate });
        onSent?.(p);
      })
      .catch((e) => setStep({ kind: "preview", preview: p, key, error: errorOf(e) }));
  };

  const templatePicker = (list: Template[]) =>
    compact && list.length > 4 ? (
      <Dropdown
        options={list.map((x) => ({ value: keyOf(x), label: `${x.name} · ${x.language}` }))}
        value={picked}
        onChange={(k) => choose(list, k)}
        accessibilityLabel={t("whatsapp.template")}
        testID="whatsapp-template"
      />
    ) : list.length <= 4 ? (
      <SegmentedControl
        options={list.map((x) => ({ value: keyOf(x), label: x.name }))}
        value={picked}
        onChange={(k) => choose(list, k)}
        accessibilityLabel={t("whatsapp.template")}
        testID="whatsapp-template"
      />
    ) : (
      <Stack gap="xs" testID="whatsapp-template">
        {list.map((x) => (
          <Button
            key={keyOf(x)}
            variant={keyOf(x) === picked ? "primary" : "ghost"}
            label={`${x.name} · ${x.language}`}
            onPress={() => choose(list, keyOf(x))}
            testID={`whatsapp-template-${keyOf(x)}`}
          />
        ))}
      </Stack>
    );
  const nameField = (
    <Stack gap="xs">
      <TextField
        label={t("whatsapp.name")}
        value={name}
        onChangeText={setName}
        testID="whatsapp-name"
      />
      {named.length ? (
        <Text variant="label" tone="muted" testID="whatsapp-name-fills">
          {t("whatsapp.nameFills", {
            fields: named.map((p) => `{{${p.name}}}`).join(", "),
          })}
        </Text>
      ) : null}
    </Stack>
  );
  const phoneField = (
    <TextField
      label={t("whatsapp.phone")}
      value={phone}
      onChangeText={setPhone}
      placeholder="+971 50 123 4567"
      keyboardType="phone-pad"
      testID="whatsapp-phone"
    />
  );
  const paramFields = (
    <>
      {asked.map((p) => (
        <TextField
          key={p.name}
          label={t("whatsapp.param", { name: p.name })}
          value={values[p.name] ?? ""}
          onChangeText={(v) => setValues((x) => ({ ...x, [p.name]: v }))}
          placeholder={p.example ? t("whatsapp.example", { example: p.example }) : undefined}
          testID={`whatsapp-param-${p.name}`}
        />
      ))}
    </>
  );
  const filledBox = template?.body ? (
    <Stack gap="xs">
      <Text variant="label" weight="medium" tone="muted">
        {t("whatsapp.message")}
      </Text>
      <Panel sunken>
        <Text variant="label" selectable testID="whatsapp-filled">
          {fillBody(template.body, filledValues)}
        </Text>
      </Panel>
    </Stack>
  ) : null;

  return (
    <Panel testID="whatsapp-action">
      <Stack gap="md">
        <Text variant="body" weight="semibold" accessibilityRole="header">
          {t("whatsapp.title")}
        </Text>
        <Text variant="label" tone="muted">
          {t("whatsapp.templateOnly")}
        </Text>
        {step.kind === "compose" ? (
          templates.length === 0 ? (
            <>
              <Text variant="body" tone="muted" testID="whatsapp-none">
                {t("whatsapp.none")}
              </Text>
              {step.error ? <Problem text={t("whatsapp.failed", { error: step.error })} /> : null}
            </>
          ) : (
            <>
              <Stack gap="xs">
                <Text variant="label" weight="medium" tone="muted">
                  {t("whatsapp.template")}
                </Text>
                {templatePicker(templates)}
              </Stack>
              {compact ? (
                <>
                  {phone.trim() && !editPhone ? (
                    <View style={styles.chipRow} testID="whatsapp-phone-chip">
                      <Text variant="label" weight="medium" tone="muted">
                        {t("whatsapp.phone")}
                      </Text>
                      <View style={[styles.chip, { borderColor: color.border }]}>
                        <LtrRun variant="label" numberOfLines={1}>
                          {phone}
                        </LtrRun>
                      </View>
                      <Button
                        variant="ghost"
                        label={t("whatsapp.change")}
                        onPress={() => setEditPhone(true)}
                        testID="whatsapp-phone-change"
                      />
                    </View>
                  ) : (
                    phoneField
                  )}
                  {filledBox}
                  <Collapsible
                    title={t("whatsapp.editFields")}
                    summary={t("whatsapp.editFieldsSummary")}
                    defaultOpen={!filled}
                    testID="whatsapp-fields"
                  >
                    <Stack gap="md">
                      {nameField}
                      {paramFields}
                    </Stack>
                  </Collapsible>
                </>
              ) : (
                <>
                  {nameField}
                  {phoneField}
                  {paramFields}
                  {filledBox}
                </>
              )}
              <Stack direction="row" gap="sm" wrap>
                <Button
                  label={t("whatsapp.preview")}
                  disabled={!template || !filled || !phone.trim()}
                  onPress={preview}
                  testID="whatsapp-preview"
                />
              </Stack>
              {step.error ? <Problem text={t("whatsapp.failed", { error: step.error })} /> : null}
            </>
          )
        ) : (
          <Panel sunken testID="whatsapp-preview-box">
            <Stack gap="sm">
              <Text
                variant="label"
                weight="semibold"
                aria-live="polite"
                accessibilityLiveRegion="polite"
              >
                {t(step.kind === "sent" ? "whatsapp.sent" : "whatsapp.previewTitle")}
              </Text>
              <Text variant="label" tone="muted" selectable>
                {t("whatsapp.to", { name: step.preview.to.name, phone: step.preview.to.phone })}
              </Text>
              <Text variant="label" tone="muted">
                {`${step.preview.template} · ${step.preview.language}`}
              </Text>
              <Text variant="body" selectable testID="whatsapp-preview-text">
                {step.preview.text}
              </Text>
            </Stack>
          </Panel>
        )}
        {step.kind === "preview" || step.kind === "sending" ? (
          <>
            <Stack direction="row" gap="sm" wrap>
              <Button
                label={t(step.kind === "sending" ? "whatsapp.sending" : "whatsapp.confirm")}
                disabled={step.kind === "sending"}
                onPress={() => confirm(step.preview, step.key)}
                testID="whatsapp-confirm"
              />
              <Button
                variant="ghost"
                label={t("whatsapp.edit")}
                disabled={step.kind === "sending"}
                onPress={() => setStep({ kind: "compose" })}
                testID="whatsapp-edit"
              />
            </Stack>
            {step.kind === "preview" && step.error ? (
              <Problem text={t("whatsapp.failed", { error: step.error })} />
            ) : null}
          </>
        ) : null}
        {step.kind === "sent" ? (
          <Stack gap="sm">
            {step.duplicate ? (
              <Text variant="label" tone="muted">
                {t("whatsapp.duplicate")}
              </Text>
            ) : null}
            <Stack direction="row" gap="sm" wrap>
              <Button
                variant="secondary"
                label={t("whatsapp.another")}
                onPress={() => setStep({ kind: "compose" })}
                testID="whatsapp-another"
              />
            </Stack>
          </Stack>
        ) : null}
      </Stack>
    </Panel>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <Text
      variant="label"
      tone="danger"
      selectable
      aria-live="polite"
      accessibilityLiveRegion="polite"
      testID="whatsapp-error"
    >
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  chipRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm },
  chip: {
    flexShrink: 1,
    minWidth: 0,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: space.xs,
  },
});
