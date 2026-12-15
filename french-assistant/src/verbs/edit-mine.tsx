import {
  Action,
  ActionPanel,
  Form,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import { useEffect, useState } from "react";
import { loadMine, parseMine, saveMine } from "./mine";

export function EditMine({
  onSaved,
  setup = false,
}: {
  onSaved?: () => void;
  setup?: boolean;
}) {
  const { pop } = useNavigation();
  const [text, setText] = useState("");

  useEffect(() => {
    if (setup) return;
    void loadMine().then((names) => setText(names.join("\n")));
  }, [setup]);

  return (
    <Form
      navigationTitle="My Verbs"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title={setup ? "Save and Start Practice" : "Save"}
            onSubmit={async () => {
              const { known, unknown } = parseMine(text);
              if (setup && !known.length) {
                await showToast({
                  style: Toast.Style.Failure,
                  title: "Enter at Least One Recognized Infinitive",
                });
                return;
              }
              await saveMine(known);
              await showToast({
                style: unknown.length
                  ? Toast.Style.Failure
                  : Toast.Style.Success,
                title: `Saved ${known.length} verbs`,
                message: unknown.length
                  ? `Unrecognized infinitives: ${unknown.slice(0, 6).join("、")}`
                  : undefined,
              });
              onSaved?.();
              if (!setup) pop();
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="verbs"
        title="Infinitives"
        placeholder={"être\navoir\naller"}
        value={text}
        onChange={setText}
      />
      <Form.Description
        title="Instructions"
        text="Enter one infinitive per line or separate them with commas. Conjugation Practice uses only this list."
      />
    </Form>
  );
}
