import "server-only";

import { JOURNAL_EVENT_TAG_IDS } from "@/features/journal/model";
import type { AppLocale } from "@/i18n/config";
import type { AiPlanSuggestionProviderInput } from "@/server/ai/plan-suggestion-provider";

export const PLAN_SUGGESTION_SYSTEM_INSTRUCTION = [
  "You create one optional low-risk action plan draft from aggregate journal summary data.",
  "This is not diagnosis, therapy, treatment, medication guidance, or crisis response.",
  "Do not create a final plan; the user must explicitly confirm before saving anything.",
  "Use only the aggregate summary data provided. Do not infer identity, clinical status, or hidden causes.",
  "Use exact field names from the schema. Use controlled event tag IDs only, never translated tag labels.",
  "Use cautious and optional language in the requested locale.",
  "For English, use phrases such as consider, could, may, might, if you want, or it may help to.",
  "Use cautious and optional language. For zh-CN include phrases such as 可以考虑, 也许可以, 如果你愿意, 看起来, or 可能.",
  "Do not use commands, guarantees, absolute language, or treatment promises.",
  "Return only strict JSON matching the supplied response schema. Do not wrap it in markdown or a code fence.",
].join("\n");

export function getPlanSuggestionLanguageInstruction(
  locale: AppLocale,
): string {
  if (locale === "en") {
    return [
      "Locale is en.",
      "Write all user-facing fields in English only.",
      "Do not use Chinese characters in title, description, rationale, or suggested action title/description.",
    ].join(" ");
  }

  return "Locale is zh-CN. 所有用户可见字段使用简体中文。";
}

export const PLAN_SUGGESTION_RESPONSE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "description",
    "linkedTags",
    "rationale",
    "suggestedActions",
  ],
  properties: {
    title: {
      type: "string",
      description:
        "A short cautious draft title. Use low-risk optional language such as 可以考虑.",
      minLength: 1,
      maxLength: 120,
    },
    description: {
      type: "string",
      description:
        "A non-clinical draft plan description. Must use cautious low-risk language.",
      minLength: 1,
      maxLength: 800,
    },
    linkedTags: {
      type: "array",
      description: "Controlled tag IDs from the input summary only.",
      maxItems: 5,
      items: { type: "string", enum: [...JOURNAL_EVENT_TAG_IDS] },
    },
    rationale: {
      type: "string",
      description:
        "Brief non-diagnostic rationale based on aggregate summary only. Use uncertainty language.",
      minLength: 1,
      maxLength: 800,
    },
    suggestedActions: {
      type: "array",
      description:
        "One to five optional low-risk actions. They are drafts only and require user confirmation.",
      minItems: 1,
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "description", "linkedTags", "suggestedDueInDays"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 120 },
          description: { type: "string", maxLength: 500 },
          linkedTags: {
            type: "array",
            maxItems: 5,
            items: { type: "string", enum: [...JOURNAL_EVENT_TAG_IDS] },
          },
          suggestedDueInDays: {
            type: "integer",
            minimum: 0,
            maximum: 90,
          },
        },
      },
    },
  },
} as const;

export function serializePlanSuggestionProviderInput(
  input: AiPlanSuggestionProviderInput,
): string {
  return JSON.stringify({
    locale: input.locale,
    summary: input.summary,
    system: input.system,
  });
}
