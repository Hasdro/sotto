/** The app opens on Call (D-154): the idle workspace merges Home's "Up next" with starting a call. */
import { Redirect } from "expo-router";

export default function Index() {
  return <Redirect href="/call" />;
}
