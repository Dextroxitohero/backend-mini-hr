import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../../..');
const RUNTIME = 'libs/audit/src/record-audit.ts';
const MESSAGE =
  'Los dobles de `testing/` son solo para Jest: impórtalos desde *.spec.ts.';
/** Las únicas reglas que se ejecutan; ninguna necesita tipos. */
const RULES = ['no-restricted-imports', 'no-restricted-syntax'];

/**
 * ESLint en otro proceso: `eslint.config.mjs` es un módulo ES, y Jest no carga
 * uno con `import()`. Sin el servicio de tipos, arranca en un segundo.
 */
const LINT = `
const { readFileSync } = require('node:fs');
const { ESLint } = require('eslint');
const { rules, cases } = JSON.parse(readFileSync(0, 'utf8'));
const eslint = new ESLint({
  ruleFilter: ({ ruleId }) => rules.includes(ruleId),
  overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
});
Promise.all(
  cases.map(async ({ code, filePath }) => {
    const [result] = await eslint.lintText(code, { filePath });
    return result.messages.map(({ ruleId, message }) => ({ ruleId, message }));
  }),
).then((found) => process.stdout.write(JSON.stringify(found)));
`;

interface Case {
  readonly code: string;
  readonly filePath: string;
}
interface Found {
  readonly ruleId: string | null;
  readonly message: string;
}

const lint = (cases: readonly Case[]): Found[][] =>
  JSON.parse(
    execFileSync(process.execPath, ['-e', LINT], {
      cwd: ROOT,
      input: JSON.stringify({ rules: RULES, cases }),
      encoding: 'utf8',
    }),
  ) as Found[][];

const FORBIDDEN: readonly string[] = [
  "import { X } from '@app/audit/testing/in-memory-audit.repository';",
  "import type { X } from '@app/audit/testing/in-memory-audit.repository';",
  "import '@app/audit/testing';",
  "import * as doubles from './testing/in-memory-audit.repository';",
  "import { X } from '../testing/x';",
  "import { X } from '../../other/testing';",
  "export { X } from './testing/x';",
  "export * from '@app/authz/testing/x';",
  "void import('@app/audit/testing/x');",
  "void import('./testing/x');",
  'void import(`@app/audit/testing/x`);',
  'void import(`./testing/${name}`);',
  "let x: import('@app/audit/testing/x').X;",
  "let x: typeof import('../testing/x');",
];

const ALLOWED: readonly string[] = [
  "import { Test } from '@nestjs/testing';",
  "void import('@nestjs/testing');",
  "let x: import('@nestjs/testing').TestingModule;",
  "import { recordAudit } from '@app/audit';",
  "import { X } from './testing-tools';",
  "import { X } from './unit-testing/x';",
  "void import('./contesting');",
  'void import(`./${name}/x`);',
  "const text = '@app/audit/testing/x';",
];

/** Fronteras del monorepo: el bloque de `testing/` las repite. */
const BOUNDARY: readonly string[] = [
  "import { X } from '../../../apps/api/src/x';",
  "import { X } from '../../libs/common/src/x';",
];

// [código, archivo, regla esperada o ninguna]
const TABLE: readonly (readonly [string, string, string | undefined])[] = [
  ...[RUNTIME, 'apps/api/src/app.module.ts'].flatMap((file) => [
    ...FORBIDDEN.map(
      (code) =>
        [
          code,
          file,
          /import\(/.test(code)
            ? 'no-restricted-syntax'
            : 'no-restricted-imports',
        ] as const,
    ),
    ...ALLOWED.map((code) => [code, file, undefined] as const),
  ]),
  // Un spec sí puede usar los dobles.
  ...FORBIDDEN.map(
    (code) => [code, 'libs/audit/src/record-audit.spec.ts', undefined] as const,
  ),
];

describe('ESLint: `testing/` solo desde specs (BE-12-001-FIX Q-1)', () => {
  let found: Found[][];
  let boundary: Found[][];
  beforeAll(() => {
    const all = lint([
      ...TABLE.map(([code, filePath]) => ({ code, filePath })),
      ...BOUNDARY.map((code) => ({ code, filePath: RUNTIME })),
    ]);
    found = all.slice(0, TABLE.length);
    boundary = all.slice(TABLE.length);
  }, 60_000);

  it.each(TABLE.map((row, index) => [...row, index] as const))(
    '%s en %s: %s',
    (_code, _file, ruleId, index) => {
      expect(found[index]).toEqual(
        ruleId
          ? [{ ruleId, message: expect.stringContaining(MESSAGE) as string }]
          : [],
      );
    },
  );

  it('la regla no quita las fronteras entre apps y librerías', () => {
    expect(boundary.map(([first]) => first?.ruleId)).toEqual(
      BOUNDARY.map(() => 'no-restricted-imports'),
    );
  });
});
