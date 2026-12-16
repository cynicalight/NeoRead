import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Allow slower CI runners more time while keeping local feedback bounded.
    testTimeout: process.env.CI ? 20_000 : 10_000,
    // Agent worktrees hold stale copies of the repository.
    exclude: [...configDefaults.exclude, ".claude/**"],
    server: {
      deps: {
        // Lobe Avatar imports UI modules that load Emoji Mart JSON through Vite.
        inline: [/@lobehub\/ui/, /@emoji-mart\/data/],
      },
    },
  },
});
