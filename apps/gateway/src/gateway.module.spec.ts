import { Test } from '@nestjs/testing';
import { GatewayModule } from './gateway.module';

describe('GatewayModule', () => {
  it('compila el módulo raíz y cierra limpio', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [GatewayModule],
    }).compile();

    expect(moduleRef.get(GatewayModule)).toBeInstanceOf(GatewayModule);
    await moduleRef.close();
  });
});
