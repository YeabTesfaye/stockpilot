import { AsyncLocalStorage } from 'node:async_hooks';
import type { client } from '../db';

export type Tx = Parameters<Parameters<(typeof client)['transaction']>[0]>[0];

/** The active tenant and its open transaction, carried through async code. */
export const tenantContext = new AsyncLocalStorage<{ tenantId: string; tx: Tx }>();
