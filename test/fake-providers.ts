import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface Reply {
  text?: string;
  calls?: { name: string; args: unknown }[];
  delay?: number;
}
export interface FakeRequest {
  provider: "claude" | "gemini";
  body: any;
  /** The task text that opened the conversation. */
  task: string;
  /** Tool outputs sent back so far, in order. */
  results: { id: string; output: string; error: boolean }[];
}

/** Speaks enough of both wire formats for the real SDKs to run against it. */
export async function startFakeProviders(respond: (r: FakeRequest) => Reply) {
  const requests: FakeRequest[] = [];
  let n = 0;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || "{}");
    const claude = req.url!.startsWith("/v1/messages");
    const request: FakeRequest = claude
      ? {
          provider: "claude",
          body,
          task: body.messages[0].content,
          results: body.messages.flatMap((m: any) =>
            Array.isArray(m.content)
              ? m.content.filter((b: any) => b.type === "tool_result").map((b: any) => ({ id: b.tool_use_id, output: b.content, error: b.is_error }))
              : [],
          ),
        }
      : {
          provider: "gemini",
          body,
          task: body.input[0].content[0].text,
          results: body.input.filter((s: any) => s.type === "function_result").map((s: any) => ({ id: s.call_id, output: s.result, error: s.is_error })),
        };
    requests.push(request);
    const reply = respond(request);
    if (reply.delay) await new Promise((r) => setTimeout(r, reply.delay));
    const calls = (reply.calls ?? []).map((c) => ({ ...c, id: `call_${++n}` }));

    if (!claude) {
      const steps: unknown[] = [{ type: "thought", signature: `sig_${++n}` }];
      if (reply.text) steps.push({ type: "model_output", content: [{ type: "text", text: reply.text }] });
      for (const c of calls) steps.push({ type: "function_call", id: c.id, name: c.name, arguments: c.args });
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id: `int_${++n}`,
          status: calls.length ? "requires_action" : "completed",
          steps,
          usage: { total_input_tokens: 100, total_output_tokens: 10, total_thought_tokens: 5 },
        }),
      );
      return;
    }
    res.setHeader("content-type", "text/event-stream");
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", {
      message: { id: `msg_${++n}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } },
    });
    let index = 0;
    const block = (start: object, deltas: object[]) => {
      send("content_block_start", { index, content_block: start });
      for (const delta of deltas) send("content_block_delta", { index, delta });
      send("content_block_stop", { index: index++ });
    };
    block({ type: "thinking", thinking: "", signature: "" }, [{ type: "signature_delta", signature: `sig_${++n}` }]);
    if (reply.text) block({ type: "text", text: "" }, (reply.text.match(/[\s\S]{1,40}/g) ?? []).map((text) => ({ type: "text_delta", text })));
    for (const c of calls) block({ type: "tool_use", id: c.id, name: c.name, input: {} }, [{ type: "input_json_delta", partial_json: JSON.stringify(c.args) }]);
    send("message_delta", { delta: { stop_reason: calls.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 15 } });
    send("message_stop", {});
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => (server.closeAllConnections(), server.close()) };
}
