import { launchCommand, LaunchType } from "@raycast/api";

// Open the view internally so a global hotkey recall does not reset a
// session that was originally opened with the command's own hotkey.
export default async function analyzeFrenchText() {
  await launchCommand({
    name: "analysis-history",
    type: LaunchType.UserInitiated,
  });
}
