import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/release/**', '**/*.mjs'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // Filenames are deliberately checked for control characters.
  { rules: { 'no-control-regex': 'off' } },
);
