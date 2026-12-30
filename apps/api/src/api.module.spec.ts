import { Test } from '@nestjs/testing';
import { ApiModule } from './api.module';
import { HealthController } from './health/health.controller';
import { PermissionsController } from './modules/rbac';

describe('ApiModule', () => {
  it('compila el módulo raíz con health/ready y rbac, y cierra limpio', async () => {
    // Valores sintéticos: compilar no abre conexiones (las sondas conectan
    // solo cuando se llama a GET /ready).
    const moduleRef = await Test.createTestingModule({
      imports: [
        ApiModule.forRoot({
          DATABASE_URL: 'postgresql://u:solo-prueba-unitaria@127.0.0.1:1/db',
          REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:1/0',
          API_READINESS_TIMEOUT_MS: 100,
        }),
      ],
    }).compile();

    expect(moduleRef.get(ApiModule)).toBeInstanceOf(ApiModule);
    expect(moduleRef.get(HealthController)).toBeInstanceOf(HealthController);
    expect(moduleRef.get(PermissionsController)).toBeInstanceOf(
      PermissionsController,
    );
    await moduleRef.close();
  });
});
