import { MAX_GITHUB_AUTOFIX_PROMPT_BYTES } from "@open-inspect/shared";
import { MAX_WEB_PROMPT_CHARS } from "@open-inspect/shared/types/prompts";
import type { ResolvedSessionAttachment } from "@open-inspect/shared/types/session-attachments";
import { describe, expect, it } from "vitest";
import { buildAutofixPrompt } from "../autofix/prompt";
import { autofixFeedbackOf, batchKindOf, buildBatchPrompt, planBatch } from "./prompt-batch";
import type { MessageRow } from "./types";

let sequence = 0;
function message(overrides: Partial<MessageRow> = {}): MessageRow {
  sequence += 1;
  return {
    id: `msg-${sequence}`,
    author_id: "part-1",
    content: `prompt ${sequence}`,
    source: "web",
    model: null,
    reasoning_effort: null,
    attachments: null,
    callback_context: null,
    client_request_id: null,
    request_fingerprint: null,
    autofix_feedback_key: null,
    autofix_pr_key: null,
    origin_context: null,
    status: "pending",
    error_message: null,
    stop_confirmation_deadline: null,
    reported_cost_usd: 0,
    created_at: sequence,
    started_at: null,
    completed_at: null,
    admitted_canonical_user_id: "user-1",
    mcp_eligible: 1,
    ...overrides,
  };
}

function feedbackMessage(id: number, pr = "github:1:1", body = `fix ${id}`): MessageRow {
  const url = `https://github.com/acme/web/pull/1#issuecomment-${id}`;
  return message({
    source: "github",
    author_id: `reviewer-${id}`,
    autofix_pr_key: pr,
    autofix_feedback_key: `github:pr_comment:${id}`,
    origin_context: JSON.stringify({
      kind: "pr_comment",
      authorType: "human",
      feedbackUrl: url,
      feedback: { version: 1, kind: "pr_comment", url, body },
    }),
    admitted_canonical_user_id: null,
    mcp_eligible: 0,
  });
}

const noAttachments = () => undefined;
const ids = (plan: ReturnType<typeof planBatch>) => plan?.messages.map((m) => m.id) ?? null;

describe("batchKindOf", () => {
  it("batches web composer prompts and pull request feedback only", () => {
    expect(batchKindOf(message())).toBe("web");
    expect(batchKindOf(feedbackMessage(1))).toBe("autofix");
    for (const source of ["slack", "linear", "automation", "agent", "api", "extension"] as const) {
      expect(batchKindOf(message({ source }))).toBeNull();
    }
    // A GitHub @mention is not Autofix feedback.
    expect(batchKindOf(message({ source: "github" }))).toBeNull();
    // A web-source prompt with a callback expects its own reply.
    expect(batchKindOf(message({ callback_context: "{}" }))).toBeNull();
  });
});

describe("planBatch", () => {
  it("runs a lone prompt on its own", () => {
    const lead = message();
    expect(planBatch(lead, [lead], noAttachments)).toBeNull();
  });

  it("gathers the author's compatible web prompts past other kinds and passes over the rest", () => {
    const lead = message();
    const sameAuthor = message();
    const otherAuthor = message({ author_id: "part-2" });
    const otherModel = message({ model: "anthropic/claude-sonnet-4-6" });
    const otherEffort = message({ reasoning_effort: "high" });
    const slack = message({ source: "slack" });
    const feedback = feedbackMessage(1);
    const later = message();
    const plan = planBatch(
      lead,
      [lead, sameAuthor, otherAuthor, otherModel, otherEffort, slack, feedback, later],
      noAttachments
    );
    expect(plan?.kind).toBe("web");
    expect(ids(plan)).toEqual([lead.id, sameAuthor.id, later.id]);
    expect(plan?.content).toContain("You have 3 messages from the same user");
  });

  it("matches the issue's example: PR feedback first, then web prompts, each one turn", () => {
    const comments = [feedbackMessage(1), feedbackMessage(2)];
    const web = [message(), message()];
    const moreComments = [feedbackMessage(3), feedbackMessage(4)];
    const queue = [...comments, ...web, ...moreComments];

    const first = planBatch(queue[0], queue, noAttachments);
    expect(ids(first)).toEqual([...comments, ...moreComments].map((m) => m.id));
    const rest = queue.filter((m) => !first!.messages.includes(m));
    expect(ids(planBatch(rest[0], rest, noAttachments))).toEqual(web.map((m) => m.id));
  });

  it("stops growing a web batch before it would exceed the prompt length", () => {
    const half = "x".repeat(MAX_WEB_PROMPT_CHARS / 2);
    const lead = message({ content: half });
    const second = message({ content: "short" });
    const tooLong = message({ content: half });
    const afterwards = message({ content: "short" });
    const plan = planBatch(lead, [lead, second, tooLong, afterwards], noAttachments);
    expect(ids(plan)).toEqual([lead.id, second.id]);
    expect(plan!.content.length).toBeLessThanOrEqual(MAX_WEB_PROMPT_CHARS);
  });

  it("stops growing a web batch before it would exceed the attachment limit", () => {
    const withAttachments = (count: number) =>
      message({
        attachments: JSON.stringify(Array.from({ length: count }, (_, i) => `${sequence}-${i}`)),
      });
    const parse = (attachments: string | null) =>
      attachments
        ? (JSON.parse(attachments) as string[]).map(
            (attachmentId) => ({ attachmentId }) as unknown as ResolvedSessionAttachment
          )
        : undefined;
    const lead = withAttachments(3);
    const second = withAttachments(3);
    const third = withAttachments(1);
    const plan = planBatch(lead, [lead, second, third], parse);
    expect(ids(plan)).toEqual([lead.id, second.id]);
    expect(plan?.attachments).toHaveLength(6);
  });

  it("rebuilds the same prompt from the original messages", () => {
    const lead = feedbackMessage(1);
    const second = feedbackMessage(2);
    const plan = planBatch(lead, [lead, second], noAttachments);
    expect(buildBatchPrompt("autofix", [lead, second], noAttachments)).toEqual({
      content: plan!.content,
      attachments: null,
    });
    // The lead keeps what its author wrote; nothing stores the merged prompt.
    expect(lead.content).toBe("prompt " + lead.id.slice(4));
  });

  it("gathers feedback for the same pull request across reviewers", () => {
    const lead = feedbackMessage(1);
    const otherPr = feedbackMessage(2, "github:1:2");
    const second = feedbackMessage(3);
    const plan = planBatch(lead, [lead, otherPr, second], noAttachments);
    expect(plan?.kind).toBe("autofix");
    expect(ids(plan)).toEqual([lead.id, second.id]);
    expect(plan?.content).toBe(
      buildAutofixPrompt([autofixFeedbackOf(lead)!, autofixFeedbackOf(second)!])
    );
  });

  it("lets feedback without a recoverable payload run on its own", () => {
    const lead = feedbackMessage(1);
    const unreadable = { ...feedbackMessage(2), origin_context: "{not json" };
    const second = feedbackMessage(3);
    expect(ids(planBatch(lead, [lead, unreadable, second], noAttachments))).toEqual([
      lead.id,
      second.id,
    ]);
    expect(planBatch(unreadable, [unreadable, second], noAttachments)).toBeNull();
  });

  it("stops growing a feedback batch before it would exceed the prompt byte limit", () => {
    const big = "y".repeat(MAX_GITHUB_AUTOFIX_PROMPT_BYTES / 2);
    const lead = feedbackMessage(1, "github:1:1", big);
    const second = feedbackMessage(2, "github:1:1", big);
    expect(planBatch(lead, [lead, second], noAttachments)).toBeNull();
  });
});

describe("buildAutofixPrompt", () => {
  it("keeps the single-feedback prompt shape", () => {
    const single = buildAutofixPrompt([autofixFeedbackOf(feedbackMessage(1))!]);
    expect(single.startsWith("Address the following pull request feedback")).toBe(true);
    expect(single).toContain('"kind": "pr_comment"');
    expect(single).not.toContain("[\n");
  });

  it("serializes several pieces as one array under one preamble", () => {
    const prompt = buildAutofixPrompt([
      autofixFeedbackOf(feedbackMessage(1))!,
      autofixFeedbackOf(feedbackMessage(2))!,
    ]);
    expect(prompt.match(/<github_feedback_data>/g)).toHaveLength(1);
    expect(prompt).toContain("Address the following 2 pieces of pull request feedback");
    expect(prompt).toContain("<github_feedback_data>\n\n[");
  });
});
