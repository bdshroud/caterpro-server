import { GoogleGenAI } from "@google/genai";

export const assistantJsonSchema = {
  type: "object",
  properties: {
    reply: {
      type: "string",
      description:
        "Clear, helpful catering recommendation response referencing ONLY real packages, prices, and menu items from the provided database catalog. Use BDT currency.",
    },
    recommendedPackageIds: {
      type: "array",
      items: { type: "string" },
      description:
        "Array of exact _id strings from the provided catalog that match the user request. Empty array if no package fits.",
    },
    suggestedQuestions: {
      type: "array",
      items: { type: "string" },
      description: "2 to 3 concise follow-up questions the user might ask next.",
    },
  },
  required: ["reply", "recommendedPackageIds", "suggestedQuestions"],
};

export interface AssistantStructuredOutput {
  reply: string;
  recommendedPackageIds: string[];
  suggestedQuestions: string[];
}

export const aiService = {
  async generateRecommendation(params: {
    apiKey: string;
    promptInput: string;
    systemInstruction: string;
  }): Promise<AssistantStructuredOutput> {
    const aiClient = new GoogleGenAI({ apiKey: params.apiKey });

    const interaction = await aiClient.interactions.create({
      model: "gemini-3.8-flash",
      input: params.promptInput,
      system_instruction: params.systemInstruction,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: assistantJsonSchema,
      },
    });

    const rawText = interaction.output_text || "";
    return JSON.parse(rawText) as AssistantStructuredOutput;
  },
};
