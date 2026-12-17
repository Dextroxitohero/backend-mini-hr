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
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  moduleNameMapper: pathsToModuleNameMapper(paths, { prefix: '<rootDir>/' }),
  collectCoverageFrom: ['apps/**/*.(t|j)s', 'libs/**/*.(t|j)s'],
  coverageDirectory: './coverage',
  testEnvironment: 'node',
};

export default jestConfig;
