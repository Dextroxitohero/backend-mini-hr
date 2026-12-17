import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvFile } from './env-file';

describe('loadEnvFile', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'mini-hr-env-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('no hace nada si el archivo no existe', () => {
    const env: Record<string, string | undefined> = {};
    expect(loadEnvFile(join(dir, '.env'), env)).toEqual([]);
    expect(env).toEqual({});
  });

  it('carga variables ausentes y no sobrescribe las del entorno', () => {
    const path = join(dir, '.env');
    writeFileSync(path, '# comentario\nNODE_ENV=development\nAPI_PORT=4001\n');
    const env: Record<string, string | undefined> = { API_PORT: '5001' };

    const loaded = loadEnvFile(path, env);

    expect(loaded).toEqual(['NODE_ENV']);
    expect(env).toEqual({ NODE_ENV: 'development', API_PORT: '5001' });
  });
});
