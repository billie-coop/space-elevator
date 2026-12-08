import { defineConfig } from 'vite-plus';

export default defineConfig({
  test: {
    projects: ['packages/space-elevator'],
  },
  fmt: {
    singleQuote: true,
    printWidth: 100,
  },
});
