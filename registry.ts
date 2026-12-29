import type { ModuleDef, ModuleType } from './types';
import { symbolsModule } from './modules/symbols';
import { wiresModule } from './modules/wires';
import { switchesModule } from './modules/switches';
import { numbersModule } from './modules/numbers';
import { mappingModule } from './modules/mapping';
import { sequenceModule } from './modules/sequence';
import { logicModule } from './modules/logic';
import { patternModule } from './modules/pattern';
import { cipherModule } from './modules/cipher';
import { memoryModule } from './modules/memory';

export const MODULES: Record<ModuleType, ModuleDef> = {
  symbols: symbolsModule,
  wires: wiresModule,
  switches: switchesModule,
  numbers: numbersModule,
  mapping: mappingModule,
  sequence: sequenceModule,
  logic: logicModule,
  pattern: patternModule,
  cipher: cipherModule,
  memory: memoryModule,
};

export const MODULE_ORDER: ModuleType[] = ['symbols', 'wires', 'switches', 'numbers', 'mapping', 'sequence', 'logic', 'pattern', 'cipher', 'memory'];
