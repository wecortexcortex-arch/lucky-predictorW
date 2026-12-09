export type LlmProviderId =
  | "gemini"
  | "nvidia"
  | "groq"
  | "openrouter"
  | "opencode"
  | "mistral"
  | "zai"
  | "sambanova"
  | "cloudflare";

export interface LlmProviderMeta {
  id: LlmProviderId;
  label: string;
  defaultModel: string;
  models: string[];
  envVars: string[];
}

export const LLM_PROVIDERS: LlmProviderMeta[] = [
  {
    id: "gemini",
    label: "Google Gemini",
    defaultModel: "gemini-4-hydrogen",
    models: ["gemini-4-hydrogen", "gemini-3.5-flash-lite"],
    envVars: ["GEMINI_API_KEY"],
  },
  {
    id: "nvidia",
    label: "NVIDIA NIM",
    defaultModel: "meta/llama-3.3-70b-instruct",
    models: ["meta/llama-3.3-70b-instruct", "deepseek-ai/deepseek-r1"],
    envVars: ["NVIDIA_API_KEY"],
  },
  {
    id: "groq",
    label: "Groq",
    defaultModel: "llama-3.3-70b-versatile",
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
    envVars: ["GROQ_API_KEY"],
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    defaultModel: "openai/gpt-4o-mini",
    models: ["openai/gpt-4o-mini", "google/gemini-2.5-flash", "anthropic/claude-3.5-haiku"],
    envVars: ["OPENROUTER_API_KEY"],
  },
  {
    id: "opencode",
    label: "OpenCode",
    defaultModel: "grok-code",
    models: ["grok-code", "qwen3-coder", "claude-sonnet-4"],
    envVars: ["OPENCODE_API_KEY"],
  },
  {
    id: "mistral",
    label: "Mistral AI",
    defaultModel: "mistral-small-latest",
    models: ["mistral-small-latest", "mistral-large-latest"],
    envVars: ["MISTRAL_API_KEY"],
  },
  {
    id: "zai",
    label: "Z.ai",
    defaultModel: "glm-4.5-flash",
    models: ["glm-4.5-flash", "glm-4.5"],
    envVars: ["ZAI_API_KEY"],
  },
  {
    id: "sambanova",
    label: "SambaNova",
    defaultModel: "Meta-Llama-3.3-70B-Instruct",
    models: ["Meta-Llama-3.3-70B-Instruct", "DeepSeek-R1-Distill-Llama-70B"],
    envVars: ["SAMBANOVA_API_KEY"],
  },
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI",
    defaultModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    models: [
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "@cf/mistral/mistral-7b-instruct-v0.2-lora",
    ],
    envVars: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"],
  },
];

export const PROVIDER_PREF_KEY = "racha_llm_provider_pref";
