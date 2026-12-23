import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CapabilityUnsupportedError, MinimalFlatPersistenceDriver } from '../src/index.mjs';

describe('minimal-persistence-driver standalone template', () => {
  it('enforces tenant scoping, optimistic locking, and explicit CAPABILITY_UNSUPPORTED on joins', async () => {
    const driver = new MinimalFlatPersistenceDriver();
    const caps = driver.capabilities();
    assert.equal(caps.tier, 'flat-limited');
    assert.equal(caps.supports('persistence.operations.offset_pagination'), true);
    assert.equal(caps.supports('persistence.operations.nested_relation_predicates'), false);

    const northCtx = { tenant: { id: 't-north' } };
    const southCtx = { tenant: { id: 't-south' } };
    await driver.createRecord(northCtx, 'customers', { id: 'c-1', name: 'North Buyer' });

    const northList = await driver.queryRecords(northCtx, 'customers', {});
    const southList = await driver.queryRecords(southCtx, 'customers', {});
    assert.equal(northList.total, 1);
    assert.equal(southList.total, 0);

    const updated = await driver.updateRecordOptimistic(northCtx, 'customers', 'c-1', 1, { name: 'North Updated' });
    assert.equal(updated.version, 2);
    const conflict = await driver.updateRecordOptimistic(northCtx, 'customers', 'c-1', 1, { name: 'Stale' });
    assert.equal(conflict, null);

    await assert.rejects(
      () => driver.queryRecords(northCtx, 'orders', { joinRelation: { table: 'customers' } }),
      CapabilityUnsupportedError,
    );
  });
});
