// Loading the icon catalog injects thousands of styles into jsdom. Interaction
// tests keep ProviderIdentity and its labels, while provider-icon.test.tsx
// exercises the real brand artwork.
const icon = Object.assign(() => null, { Avatar: () => null });

export {
  icon as Claude,
  icon as DeepSeek,
  icon as Gemini,
  icon as Kimi,
  icon as OpenAI,
  icon as Qwen,
  icon as Zhipu,
};
