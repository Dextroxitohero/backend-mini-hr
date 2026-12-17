import { Test } from '@nestjs/testing';
import { ApiModule } from './api.module';

describe('ApiModule', () => {
  it('compila el módulo raíz y cierra limpio', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ApiModule],
    }).compile();

    expect(moduleRef.get(ApiModule)).toBeInstanceOf(ApiModule);
    await moduleRef.close();
  });
});
