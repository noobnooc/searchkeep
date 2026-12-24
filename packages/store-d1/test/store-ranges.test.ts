import { rangeContract } from '@searchkeep/core/testing';
import { afterAll } from 'vitest';
import { D1Store } from '../src/store.js';
import { freshD1 } from './helpers.js';
import { recordPlans } from './plans.js';

const plans = recordPlans();
rangeContract('D1', async () => new D1Store(plans.recording(await freshD1())));
afterAll(async () => plans.expectSeeks(5), 60_000);
