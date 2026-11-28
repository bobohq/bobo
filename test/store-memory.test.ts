// The in-memory adapter, checked against what the Store interface promises.
// The promises themselves are in helpers/store-contract.ts, which every
// adapter runs.

import { MemoryStore } from '../src/store/index';
import { storeContract } from './helpers/store-contract';

storeContract('MemoryStore', () => new MemoryStore());
