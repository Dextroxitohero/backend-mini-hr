// @ts-check
import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Frontera del monorepo: una app nunca importa código de otra app ni las
// librerías importan apps; lo compartido vive en libs/* (alias @app/*).
const MONOREPO_BOUNDARY = [
  {
    group: ['**/apps/**', '../../*/src/**', '../../../apps/**'],
    message:
      'No importes código de otra app; mueve lo compartido a libs/* y usa @app/*.',
  },
  {
    group: ['**/libs/*/src/**', '../../libs/**'],
    message: 'Importa las librerías por su alias (@app/common, @app/config).',
  },
];

// Dobles de prueba (`testing/`) por alias o ruta relativa; no `@nestjs/testing`.
const TEST_DOUBLES = '^(@app|\\.{1,2})/(.*/)?testing(/|$)';
/** La misma expresión en un selector de AST, que no admite `/` dentro. */
const TEST_DOUBLES_SELECTOR = `/${TEST_DOUBLES.replaceAll('/', '\\u002F')}/`;
const TEST_DOUBLES_MESSAGE =
  'Los dobles de `testing/` son solo para Jest: impórtalos desde *.spec.ts.';

export default tseslint.config(
  {
    ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'eslint.config.mjs'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  eslintConfigPrettier,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/explicit-function-return-type': 'off',
    },
  },
  {
    files: ['apps/**/*.ts', 'libs/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: MONOREPO_BOUNDARY }],
    },
  },
  // Repite MONOREPO_BOUNDARY: la última configuración de una regla sustituye a
  // la anterior, no se suma.
  {
    files: ['apps/**/*.ts', 'libs/**/*.ts'],
    ignores: ['**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...MONOREPO_BOUNDARY,
            { regex: TEST_DOUBLES, message: TEST_DOUBLES_MESSAGE },
          ],
        },
      ],
      // `no-restricted-imports` no mira `import()` ni el tipo `import('…').X`.
      'no-restricted-syntax': [
        'error',
        ...[
          `ImportExpression > Literal[value=${TEST_DOUBLES_SELECTOR}]`,
          // Basta el primer tramo: lo que sigue a una variable no se conoce.
          `ImportExpression > TemplateLiteral > TemplateElement:first-child[value.cooked=${TEST_DOUBLES_SELECTOR}]`,
          `TSImportType > Literal[value=${TEST_DOUBLES_SELECTOR}]`,
        ].map((selector) => ({ selector, message: TEST_DOUBLES_MESSAGE })),
      ],
    },
  },
);
