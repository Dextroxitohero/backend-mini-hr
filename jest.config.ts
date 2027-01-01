import type { Config } from 'jest';
import { pathsToModuleNameMapper } from 'ts-jest';
import ts from 'typescript';

type TsConfigWithPaths = {
  compilerOptions?: { paths?: Record<string, string[]> };
};

// Los alias (@app/*) viven en tsconfig.json; se leen de ahí para no duplicarlos.
const { config } = ts.readConfigFile('./tsconfig.json', (path) =>
  ts.sys.readFile(path),
) as { config?: TsConfigWithPaths };
const paths = config?.compilerOptions?.paths ?? {};

// Solo pruebas unitarias (ADR-003): sin E2E ni integración.
const jestConfig: Config = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: '.',
  roots: ['<rootDir>/apps', '<rootDir>/libs'],
  // Solo `*.spec.ts`; los `*.e2e-spec.ts` no coinciden y además se ignoran.
  testRegex: '.*\\.spec\\.ts$',
  testPathIgnorePatterns: ['/node_modules/', '/dist/', '\\.e2e-spec\\.ts$'],
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  moduleNameMapper: pathsToModuleNameMapper(paths, { prefix: '<rootDir>/' }),
  // Excluye arranques (main.ts), barriles (index.ts), tipos puros y specs.
  collectCoverageFrom: [
    'apps/**/*.(t|j)s',
    'libs/**/*.(t|j)s',
    '!**/main.ts',
    '!**/index.ts',
    '!**/types.ts',
    '!**/*.d.ts',
    '!**/*.spec.ts',
    '!**/*.e2e-spec.ts',
  ],
  coverageDirectory: './coverage',
  coverageReporters: ['text', 'text-summary', 'lcov'],
  // Umbral mínimo (BE-01-016, BE-12-009): `test:cov` falla si baja.
  coverageThreshold: {
    // Jest lo aplica a lo que no tiene umbral propio aquí abajo.
    global: { statements: 95, branches: 90, functions: 95, lines: 95 },
    // Las branches que faltan en `modules/audit` son de los metadatos que
    // TypeScript emite para los decoradores, no de su lógica.
    './apps/api/src/modules/audit/': {
      statements: 95,
      branches: 88,
      functions: 95,
      lines: 95,
    },
    './libs/audit/': {
      statements: 95,
      branches: 95,
      functions: 95,
      lines: 95,
    },
    './libs/authz/': { lines: 80 },
    './libs/common/': { lines: 80 },
    './libs/config/': { lines: 80 },
    './libs/notifications/': { lines: 80 },
  },
  testEnvironment: 'node',
};

export default jestConfig;
