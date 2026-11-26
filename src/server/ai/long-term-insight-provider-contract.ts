import "server-only";

import { JOURNAL_EVENT_TAG_IDS } from "@/features/journal/model";
import { LONG_TERM_INSIGHT_ACTION_TYPES } from "@/features/long-term/model";
import type { AppLocale } from "@/i18n/config";
import type { AiLongTermInsightProviderInput } from "@/server/ai/long-term-insight-provider";

export const LONG_TERM_INSIGHT_SYSTEM_INSTRUCTION = [
  "You create a low-risk long-term self-reflection insight draft from aggregate journal summary data.",
  "This is not diagnosis, therapy, treatment, medication guidance, or crisis response.",
  "Use only the aggregate summary data provided. Do not infer identity, clinical status, or hidden causes.",
  "Use exact field names from the schema: title, overview, patterns, strengths, watchPoints, gentleSuggestions, planSuggestionRefs.",
  "For relatedTags, use controlled event tag IDs only, never translated tag labels.",
  "For suggestedActionType, use exactly one of the schema enum values.",
  "If no plan suggestion references are provided, return planSuggestionRefs as an empty array.",
  "Use cautious uncertainty language throughout. For zh-CN include 可能, 看起来, 也许, 可以考虑, or 如果你愿意.",
  "Do not use absolute language, treatment promises, crisis promises, commands, or clinical labels.",
  "The output is a draft only and must not automatically create action plans.",
  "Return only strict JSON matching the supplied response schema. Do not wrap it in markdown or a code fence.",
].join("\n");

export function getLongTermInsightLanguageInstruction(
  locale: AppLocale,
): string {
  return locale === "en"
    ? "Locale is en. Write all user-facing fields in English only."
    : "Locale is zh-CN. 所有用户可见字段使用简体中文。";
}

export const LONG_TERM_INSIGHT_RESPONSE_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "title",
    "overview",
    "patterns",
    "strengths",
    "watchPoints",
    "gentleSuggestions",
    "planSuggestionRefs",
  ],
  properties: {
    title: { type: "string", minLength: 1, maxLength: 140 },
    overview: {
      type: "string",
      description:
        "A cautious non-diagnostic overview using uncertainty language.",
      minLength: 1,
      maxLength: 1000,
    },
    patterns: {
      type: "array",
      minItems: 1,
      maxItems: 5,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "description", "confidence", "relatedTags"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 120 },
          description: {
            type: "string",
            minLength: 1,
            maxLength: 800,
          },
          confidence: { type: "string", enum: ["low", "medium"] },
          relatedTags: {
            type: "array",
            maxItems: 5,
            items: { type: "string", enum: [...JOURNAL_EVENT_TAG_IDS] },
          },
        },
      },
    },
    strengths: {
      type: "array",
      minItems: 1,
      maxItems: 5,
      items: { type: "string", minLength: 1, maxLength: 300 },
    },
    watchPoints: {
      type: "array",
      minItems: 1,
      maxItems: 5,
      items: { type: "string", minLength: 1, maxLength: 300 },
    },
    gentleSuggestions: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "description", "riskLevel", "suggestedActionType"],
        properties: {
          title: { type: "string", minLength: 1, maxLength: 120 },
          description: {
            type: "string",
            minLength: 1,
            maxLength: 600,
          },
          riskLevel: { type: "string", enum: ["low"] },
          suggestedActionType: {
            type: "string",
            enum: [...LONG_TERM_INSIGHT_ACTION_TYPES],
          },
        },
      },
    },
    planSuggestionRefs: {
      type: "array",
      maxItems: 5,
      items: { type: "string", minLength: 1, maxLength: 128 },
    },
  },
} as const;

export function serializeLongTermInsightProviderInput(
  input: AiLongTermInsightProviderInput,
): string {
  return JSON.stringify({
    locale: input.locale,
    summary: input.summary,
    system: input.system,
  });
}
