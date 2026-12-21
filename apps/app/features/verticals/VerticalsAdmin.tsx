/**
 * Verticals (D-158): company admins and sales managers add, edit and archive the selling verticals
 * agents pick at call start. Every field shows a live character count against the server limit
 * (VERTICAL_LIMITS, shared with the server). Saving refreshes the call bundle so the picker shows
 * the change at once. The long parts (the AI notes, the steering prompt, the archived list) fold
 * into remembered Collapsibles with a one-line summary (D-163).
 */
import { VERTICAL_LIMITS, type Vertical } from "@sotto/shared";
import {
  Badge,
  Button,
  Collapsible,
  EmptyState,
  IconButton,
  layout,
  PageHeader,
  Panel,
  Screen,
  Spinner,
  Stack,
  space,
  Text,
  TextField,
} from "@sotto/ui";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { refreshCloud } from "../../lib/cloud";
import { useIsWide } from "../../lib/responsive";
import { cleanInput, type VerticalInput, verticalsApi } from "./api";
import { useVerticalText } from "./strings";

/** A metadata line in the form, with a local id so React keeps each field's focus and text. */
type FormState = Omit<VerticalInput, "metadata"> & {
  metadata: { id: number; key: string; value: string }[];
};
let lineSeq = 0;
const nextLineId = () => {
  lineSeq += 1;
  return lineSeq;
};

const EMPTY: VerticalInput = { name: "", description: "", metadata: [], prompt: "" };

export function VerticalsAdmin() {
  const tv = useVerticalText();
  const wide = useIsWide();
  const [items, setItems] = useState<Vertical[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    setFailed(false);
    verticalsApi
      .all()
      .then(setItems)
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  const after = (p: Promise<unknown>) =>
    p.then(() => {
      setEditing(null);
      setNotice(tv("admin.saved"));
      load();
      void refreshCloud();
    });

  const active = (items ?? []).filter((v) => !v.archived);
  const archived = (items ?? []).filter((v) => v.archived);

  return (
    <Screen scroll maxWidth={layout.contentMaxWidth} testID="verticals-admin">
      <Stack gap="lg">
        <PageHeader
          title={tv("admin.title")}
          subtitle={tv("admin.intro")}
          icon="target"
          compact={!wide}
          actions={
            editing === null && items !== null ? (
              <Button
                label={tv("admin.add")}
                onPress={() => {
                  setNotice(null);
                  setEditing("new");
                }}
                testID="vertical-add"
              />
            ) : null
          }
        />
        {notice ? (
          <Text
            variant="label"
            tone="muted"
            accessibilityLiveRegion="polite"
            testID="vertical-notice"
          >
            {notice}
          </Text>
        ) : null}
        {failed ? (
          <EmptyState
            testID="verticals-error"
            title={tv("admin.loadError")}
            action={{ label: tv("admin.retry"), onPress: load }}
          />
        ) : items === null ? (
          <Spinner />
        ) : null}
        {editing === "new" ? (
          <VerticalForm
            initial={EMPTY}
            onCancel={() => setEditing(null)}
            onSave={(input) => after(verticalsApi.create(input))}
          />
        ) : null}
        {items !== null && active.length === 0 && editing !== "new" ? (
          <EmptyState testID="verticals-empty" title={tv("admin.empty")} />
        ) : null}
        {active.map((v) =>
          editing === v.id ? (
            <VerticalForm
              key={v.id}
              initial={v}
              onCancel={() => setEditing(null)}
              onSave={(input) => after(verticalsApi.update(v.id, input))}
            />
          ) : (
            <VerticalRow
              key={v.id}
              vertical={v}
              busy={editing !== null}
              onEdit={() => {
                setNotice(null);
                setEditing(v.id);
              }}
              onArchive={() => void after(verticalsApi.archive(v.id))}
            />
          ),
        )}
        {archived.length > 0 ? (
          <Collapsible
            title={tv("admin.archived")}
            summary={tv("admin.archivedCount", { n: String(archived.length) })}
            sectionId="verticals.archived"
            testID="vertical-archived"
          >
            <Stack gap="lg">
              {archived.map((v) => (
                <VerticalRow
                  key={v.id}
                  vertical={v}
                  busy={editing !== null}
                  onRestore={() => void after(verticalsApi.update(v.id, { archived: false }))}
                />
              ))}
            </Stack>
          </Collapsible>
        ) : null}
      </Stack>
    </Screen>
  );
}

function VerticalRow({
  vertical: v,
  busy,
  onEdit,
  onArchive,
  onRestore,
}: {
  vertical: Vertical;
  busy: boolean;
  onEdit?: () => void;
  onArchive?: () => void;
  onRestore?: () => void;
}) {
  const tv = useVerticalText();
  return (
    <Panel testID={`vertical-${v.id}`}>
      <Stack gap="sm">
        <View style={styles.rowHead}>
          <Text variant="heading" weight="semibold" style={styles.grow}>
            {v.name}
          </Text>
          {v.archived ? <Badge label={tv("admin.archived")} /> : null}
        </View>
        {v.description ? (
          <Text variant="body" tone="muted">
            {v.description}
          </Text>
        ) : null}
        <Text variant="label" tone="muted">
          {tv("admin.lines", { n: String(v.metadata.length) })}
        </Text>
        <View style={styles.actions}>
          {onEdit ? (
            <Button
              variant="secondary"
              label={tv("admin.edit")}
              onPress={onEdit}
              disabled={busy}
              testID={`vertical-edit-${v.id}`}
            />
          ) : null}
          {onArchive ? (
            <Button
              variant="ghost"
              label={tv("admin.archive")}
              onPress={onArchive}
              disabled={busy}
              testID={`vertical-archive-${v.id}`}
            />
          ) : null}
          {onRestore ? (
            <Button
              variant="secondary"
              label={tv("admin.restore")}
              onPress={onRestore}
              disabled={busy}
              testID={`vertical-restore-${v.id}`}
            />
          ) : null}
        </View>
      </Stack>
    </Panel>
  );
}

/** "12 of 60", turning to the notice tone at the limit. */
function Counter({ n, max, testID }: { n: number; max: number; testID?: string }) {
  const tv = useVerticalText();
  return (
    <Text variant="label" tone={n >= max ? "notice" : "muted"} testID={testID}>
      {tv("admin.count", { n: String(n), max: String(max) })}
    </Text>
  );
}

export function VerticalForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: VerticalInput;
  onSave: (input: VerticalInput) => Promise<unknown>;
  onCancel: () => void;
}) {
  const tv = useVerticalText();
  const [form, setForm] = useState<FormState>(() => ({
    name: initial.name,
    description: initial.description,
    metadata: initial.metadata.map((m) => ({ ...m, id: nextLineId() })),
    prompt: initial.prompt,
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const L = VERTICAL_LIMITS;
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const setLine = (i: number, patch: Partial<{ key: string; value: string }>) =>
    set({ metadata: form.metadata.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const save = () => {
    setSaving(true);
    setError(null);
    onSave(
      cleanInput({ ...form, metadata: form.metadata.map(({ key, value }) => ({ key, value })) }),
    )
      .catch(() => setError(tv("admin.error")))
      .finally(() => setSaving(false));
  };
  return (
    <Panel testID="vertical-form">
      <Stack gap="md">
        <View style={styles.field}>
          <TextField
            label={tv("admin.name")}
            value={form.name}
            maxLength={L.name}
            onChangeText={(name) => set({ name })}
            testID="vertical-name"
          />
          <Counter n={form.name.length} max={L.name} testID="vertical-name-count" />
        </View>
        <View style={styles.field}>
          <TextField
            label={tv("admin.description")}
            value={form.description}
            maxLength={L.description}
            multiline
            height={72}
            onChangeText={(description) => set({ description })}
            testID="vertical-description"
          />
          <Counter n={form.description.length} max={L.description} />
        </View>
        <Collapsible
          title={tv("admin.metadata")}
          summary={tv("admin.lines", { n: String(form.metadata.length) })}
          defaultOpen
          sectionId="verticals.form.notes"
          testID="vertical-notes"
        >
          <Stack gap="sm">
            <Text variant="label" tone="muted">
              {tv("admin.metadataHelp")}
            </Text>
            {form.metadata.map((m, i) => (
              <View key={m.id} style={styles.line} testID={`vertical-line-${i}`}>
                <View style={styles.key}>
                  <TextField
                    accessibilityLabel={`${tv("admin.key")} ${i + 1}`}
                    placeholder={tv("admin.key")}
                    value={m.key}
                    maxLength={L.metadataKey}
                    onChangeText={(key) => setLine(i, { key })}
                  />
                </View>
                <View style={styles.grow}>
                  <TextField
                    accessibilityLabel={`${tv("admin.value")} ${i + 1}`}
                    placeholder={tv("admin.value")}
                    value={m.value}
                    maxLength={L.metadataValue}
                    onChangeText={(value) => setLine(i, { value })}
                  />
                </View>
                <IconButton
                  icon="close"
                  label={tv("admin.removeLine", { n: String(i + 1) })}
                  onPress={() => set({ metadata: form.metadata.filter((_, j) => j !== i) })}
                />
              </View>
            ))}
            <View style={styles.actions}>
              <Button
                variant="ghost"
                label={tv("admin.addLine")}
                disabled={form.metadata.length >= L.metadataPairs}
                onPress={() =>
                  set({ metadata: [...form.metadata, { id: nextLineId(), key: "", value: "" }] })
                }
                testID="vertical-add-line"
              />
              <Counter n={form.metadata.length} max={L.metadataPairs} />
            </View>
          </Stack>
        </Collapsible>
        <Collapsible
          title={tv("admin.prompt")}
          summary={tv("admin.count", { n: String(form.prompt.length), max: String(L.prompt) })}
          defaultOpen
          sectionId="verticals.form.prompt"
          testID="vertical-steer"
        >
          <View style={styles.field}>
            <TextField
              accessibilityLabel={tv("admin.prompt")}
              value={form.prompt}
              maxLength={L.prompt}
              multiline
              height={180}
              onChangeText={(prompt) => set({ prompt })}
              testID="vertical-prompt"
            />
            <Text variant="label" tone="muted">
              {tv("admin.promptHelp")}
            </Text>
            <Counter n={form.prompt.length} max={L.prompt} testID="vertical-prompt-count" />
          </View>
        </Collapsible>
        {error ? (
          <Text variant="label" tone="notice" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <Button
            label={tv("admin.save")}
            onPress={save}
            busy={saving}
            disabled={!form.name.trim()}
            testID="vertical-save"
          />
          <Button variant="ghost" label={tv("admin.cancel")} onPress={onCancel} />
        </View>
      </Stack>
    </Panel>
  );
}

const styles = StyleSheet.create({
  field: { gap: space.xs },
  rowHead: { flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
  grow: { flex: 1, minWidth: 160 },
  key: { flexBasis: 160, flexGrow: 0, flexShrink: 1, minWidth: 120 },
  line: { flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
  actions: { flexDirection: "row", alignItems: "center", gap: space.sm, flexWrap: "wrap" },
});
