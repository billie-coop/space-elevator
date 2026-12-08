import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    projects: ['packages/space-elevator', 'apps/website'],
  },
  fmt: {
    singleQuote: true,
    printWidth: 100,
  },
});
