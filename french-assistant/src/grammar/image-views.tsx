import {
  Action,
  ActionPanel,
  Clipboard,
  confirmAlert,
  Detail,
  Form,
  showToast,
  Toast,
  useNavigation,
} from "@raycast/api";
import type { AIConfig } from "../ai/client";
import { ImageDraftResponseError } from "./image-response";
import {
  imageConnection,
  imagePreferences,
  thinkingChoices,
  type ImageSettings,
  type ImageExchange,
} from "./image-settings";

export function ImageParametersForm({
  config,
  saved,
  save,
  generate,
  navigationTitle = "Grammar Image Parameters",
}: {
  config: AIConfig;
  saved: ImageSettings;
  save: (settings: ImageSettings) => Promise<void>;
  generate: (settings: ImageSettings) => void;
  navigationTitle?: string;
}) {
  const { pop } = useNavigation();
  const cli = imageConnection(config) === "codex";
  return (
    <Form
      navigationTitle={navigationTitle}
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Remember Settings and Continue"
            onSubmit={async (v: { max?: string; thinking: string }) => {
              try {
                const settings = imagePreferences(config, {
                  maxTokens: cli ? saved.maxTokens : Number(v.max),
                  thinking: v.thinking,
                });
                await save(settings);
                pop();
                generate(settings);
              } catch (e) {
                await showToast({
                  style: Toast.Style.Failure,
                  title: navigationTitle,
                  message: e instanceof Error ? e.message : String(e),
                });
              }
            }}
          />
        </ActionPanel>
      }
    >
      <Form.Description
        text={`${config.model} · Settings are remembered for this model. Available reasoning values depend on the model; use Default if the provider rejects a setting.`}
      />
      {!cli && (
        <Form.TextField
          id="max"
          title="Max Output Tokens"
          defaultValue={String(saved.maxTokens)}
        />
      )}
      <Form.Dropdown
        id="thinking"
        title="Reasoning"
        defaultValue={saved.thinking}
      >
        {thinkingChoices(config).map((value) => (
          <Form.Dropdown.Item
            key={value}
            value={value}
            title={
              value === "default"
                ? "Provider Default"
                : value.startsWith("budget:")
                  ? value.slice(7) + " Reasoning Tokens"
                  : value[0].toUpperCase() + value.slice(1)
            }
          />
        ))}
      </Form.Dropdown>
      {cli && (
        <Form.Description text="Codex CLI has no explicit output token cap in this workflow." />
      )}
    </Form>
  );
}

function code(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => "    " + line)
    .join("\n");
}

export function ImageExchangeView({
  exchange,
  error,
}: {
  exchange?: ImageExchange;
  error?: unknown;
}) {
  const raw = exchange?.raw;
  let metadata: Record<string, unknown> | undefined = exchange?.usage && {
    usage: exchange.usage,
  };
  if (raw && exchange?.request.provider !== "Codex CLI") {
    try {
      const data = JSON.parse(raw);
      metadata = {
        model: data?.modelVersion ?? data?.model,
        finishReason:
          data?.candidates?.[0]?.finishReason ??
          data?.choices?.[0]?.finish_reason,
        usage: data?.usageMetadata ?? data?.usage,
      };
    } catch {
      /* The raw response is still available. */
    }
  }
  const title = error
    ? "Grammar Image Request Failed"
    : "Grammar Image Request Details";
  const summary =
    exchange &&
    JSON.stringify(
      {
        ...exchange.request,
        httpStatus: exchange.status,
        responseBytes: raw === undefined ? undefined : Buffer.byteLength(raw),
        ...(metadata && { response: metadata }),
      },
      null,
      2,
    );
  return (
    <Detail
      navigationTitle={title}
      markdown={[
        "# " + title,
        error && code(error instanceof Error ? error.message : String(error)),
        summary && "## Request and Response\n\n" + code(summary),
        error &&
          raw &&
          "## Response Preview\n\n" +
            code(raw.slice(0, 6000)) +
            (raw.length > 6000
              ? "\n\nPreview shortened. Copy the full response for inspection."
              : ""),
        error && raw === undefined && "No complete response body was captured.",
      ]
        .filter(Boolean)
        .join("\n\n")}
      actions={
        raw !== undefined || error instanceof ImageDraftResponseError ? (
          <ActionPanel>
            {error instanceof ImageDraftResponseError && (
              <Action.CopyToClipboard
                title="Copy Diagnostics"
                content={error.diagnostics}
              />
            )}
            {raw !== undefined && (
              <Action
                title={
                  exchange?.request.provider === "Codex CLI"
                    ? "Copy Full JSONL Response"
                    : "Copy Full Response"
                }
                onAction={async () => {
                  if (
                    await confirmAlert({
                      title: "Copy Full Model Response?",
                      message:
                        "The response may contain private text or other echoed data. Review it before sharing. Request headers and image bytes are not added to the clipboard.",
                      primaryAction: { title: "Copy Response" },
                    })
                  )
                    await Clipboard.copy(raw);
                }}
              />
            )}
          </ActionPanel>
        ) : undefined
      }
    />
  );
}
