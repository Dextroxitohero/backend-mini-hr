import { Test } from '@nestjs/testing';
import { GatewayModule } from './gateway.module';
import { HealthController } from './health/health.controller';

describe('GatewayModule', () => {
  it('compila el módulo raíz con health/ready y cierra limpio', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        GatewayModule.forRoot({
          API_INTERNAL_URL: 'http://127.0.0.1:1',
          GATEWAY_READINESS_TIMEOUT_MS: 100,
        }),
      ],
    }).compile();

    expect(moduleRef.get(GatewayModule)).toBeInstanceOf(GatewayModule);
    expect(moduleRef.get(HealthController)).toBeInstanceOf(HealthController);
    await moduleRef.close();
  });
});
