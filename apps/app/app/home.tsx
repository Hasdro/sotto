/** Legacy `/home` alias (D-154): redirects to `/call`, preserving `?step=` for follow-up notices. */
import { Redirect, useLocalSearchParams } from "expo-router";

export default function HomeRoute() {
  const { step } = useLocalSearchParams<{ step?: string | string[] }>();
  const stepId = Array.isArray(step) ? step[0] : step;
  return <Redirect href={{ pathname: "/call", params: stepId ? { step: stepId } : {} }} />;
}
