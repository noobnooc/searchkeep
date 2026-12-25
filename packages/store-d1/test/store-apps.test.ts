import { appContract } from '@searchkeep/core/testing';
import { D1Store } from '../src/store.js';
import { freshD1 } from './helpers.js';

appContract('D1', async () => new D1Store(await freshD1()));
