import { GoogleGenAI } from "@google/genai";
import { metric } from "@vercel/functions";
import { NextResponse } from "next/server";
import {
  COACH_REPORT_JSON_SCHEMA,
  COACH_SYSTEM_INSTRUCTION,
  buildCoachUserInput,
  parseGeminiCoachResponse,
} from "@/lib/ai/coachPrompt";
import { CoachAnalysisRequestSchema } from "@/types/badminton";

export async function POST(request: Request): Promise<Response> {
  const startedAt = performance.now();
  const model = process.env.GEMINI_MODEL?.trim() || "gemini-4-hydrogen";

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    metric("badminton.coach.requests", 1, { outcome: "bad_json", model });
    return NextResponse.json(
      { code: "INVALID_JSON", error: "請求內容必須為有效的 JSON 格式。" },
      { status: 400 }
    );
  }

  const parsedReq = CoachAnalysisRequestSchema.safeParse(rawBody);
  if (!parsedReq.success) {
    metric("badminton.coach.requests", 1, { outcome: "validation_error", model });
    return NextResponse.json(
      {
        code: "INVALID_PAYLOAD",
        error: "訓練摘要資料格式驗證失敗。",
        details: parsedReq.error.issues.slice(0, 3),
      },
      { status: 400 }
    );
  }

  if (!process.env.GEMINI_API_KEY) {
    metric("badminton.coach.requests", 1, { outcome: "missing_key", model });
    metric("badminton.coach.duration_ms", performance.now() - startedAt, {
      outcome: "missing_key",
    });
    return NextResponse.json(
      {
        code: "MISSING_API_KEY",
        error:
          "尚未設定 GEMINI_API_KEY 環境變數。請在 web/.env.local 或 Vercel Project Settings 中加入金鑰，或先點擊「離線規則預覽（非 Gemini）」。",
      },
      { status: 503 }
    );
  }

  try {
    const client = new GoogleGenAI({});
    const interaction = await client.interactions.create({
      model,
      system_instruction: COACH_SYSTEM_INSTRUCTION,
      input: buildCoachUserInput(parsedReq.data),
      generation_config: {
        thinking_level: "medium",
        max_output_tokens: 32768,
      },
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: COACH_REPORT_JSON_SCHEMA,
      },
    });

    if (!interaction.output_text) {
      metric("badminton.coach.requests", 1, { outcome: "empty_output", model });
      return NextResponse.json(
        {
          code: "EMPTY_MODEL_OUTPUT",
          error: "Gemini 模型未回傳文字內容，請稍後重試。",
        },
        { status: 502 }
      );
    }

    const report = parseGeminiCoachResponse(interaction.output_text, model, parsedReq.data.summary);
    metric("badminton.coach.requests", 1, { outcome: "success", model });
    metric("badminton.coach.duration_ms", performance.now() - startedAt, {
      outcome: "success",
    });

    return NextResponse.json(report, { status: 200 });
  } catch (err) {
    metric("badminton.coach.requests", 1, { outcome: "error", model });
    metric("badminton.coach.duration_ms", performance.now() - startedAt, {
      outcome: "error",
    });
    const message = err instanceof Error ? err.message : "未知錯誤";
    return NextResponse.json(
      {
        code: "GEMINI_API_ERROR",
        error: `呼叫 Gemini 教練 API 失敗：${message.slice(0, 180)}`,
      },
      { status: 502 }
    );
  }
}
