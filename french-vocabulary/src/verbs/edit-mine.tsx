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

export function EditMine({ onSaved }: { onSaved?: () => void }) {
  const { pop } = useNavigation();
  const [text, setText] = useState("");

  useEffect(() => {
    void loadMine().then((names) => setText(names.join("\n")));
  }, []);

  return (
    <Form
      navigationTitle="My Verbs"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Save"
            onSubmit={async () => {
              const { known, unknown } = parseMine(text);
              await saveMine(known);
              await showToast({
                style: unknown.length
                  ? Toast.Style.Failure
                  : Toast.Style.Success,
                title: `Saved ${known.length} verbs`,
                message: unknown.length
                  ? `Not in the lexicon: ${unknown.slice(0, 6).join("、")}`
                  : "Common and all verbs remain available.",
              });
              onSaved?.();
              pop();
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
        text="Enter one infinitive per line or separate them with commas. Random from My Verbs uses only this list."
      />
    </Form>
  );
}
