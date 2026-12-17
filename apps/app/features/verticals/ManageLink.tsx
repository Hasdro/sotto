/** "Verticals" link for admins and sales managers (D-158), shown on the Playbook page. */
import { Button } from "@sotto/ui";
import { router } from "expo-router";
import { useFeature } from "../../components/FeatureGate";
import { useVerticalText } from "./strings";

export function ManageVerticalsLink() {
  const tv = useVerticalText();
  const gate = useFeature("call_verticals");
  if (gate.state !== "available") return null;
  return (
    <Button
      variant="ghost"
      label={tv("admin.title")}
      onPress={() => router.push("/verticals")}
      testID="verticals-manage"
    />
  );
}
