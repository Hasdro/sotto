/**
 * The selling-vertical dropdown (D-158): on the call start screen next to the audio source, and
 * as a compact chip in the live call header so the agent can switch mid-call (the next card uses
 * it). Hidden when the company has no verticals or the feature is off for this person.
 */
import { Dropdown } from "@sotto/ui";
import { useFeature } from "../../components/FeatureGate";
import { useCloud } from "../../lib/useCloud";
import { selectVertical, useSelectedVerticalId } from "./selection";
import { useVerticalText } from "./strings";

const NONE = "__none__";

export function VerticalPicker({ testID = "vertical-picker" }: { testID?: string }) {
  const cloud = useCloud();
  const gate = useFeature("call_verticals");
  const tv = useVerticalText();
  const user = cloud.status === "signed_in" ? (cloud.me?.user?.id ?? null) : null;
  const chosen = useSelectedVerticalId(user);
  const verticals = cloud.status === "signed_in" ? (cloud.bundle?.verticals ?? []) : [];
  if (gate.state !== "available" || verticals.length === 0) return null;
  const value = chosen && verticals.some((v) => v.id === chosen) ? chosen : NONE;
  return (
    <Dropdown<string>
      variant="chip"
      prefix={tv("picker.prefix")}
      active={value !== NONE}
      accessibilityLabel={tv("picker.label")}
      value={value}
      onChange={(id) => selectVertical(user, id === NONE ? null : id)}
      options={[
        { value: NONE, label: tv("picker.none"), description: tv("picker.noneBody") },
        ...verticals.map((v) => ({
          value: v.id,
          label: v.name,
          ...(v.description ? { description: v.description } : {}),
        })),
      ]}
      testID={testID}
    />
  );
}
