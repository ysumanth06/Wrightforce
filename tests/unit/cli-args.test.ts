import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseGeneratorArgs } from '../../generators/test-generator';

describe('CLI argument parsing', () => {
  it('never leaks flags like --refresh or --dry-run into the object list', () => {
    const opts = parseGeneratorArgs(
      ['--refresh', '--dry-run', '--max-fields', '25', '--personas', 'Admin,Standard Rep', '--types', 'fls,picklists', 'Account', 'Contact'],
      ['Lead'],
    );
    assert.deepEqual(opts.objects, ['Account', 'Contact']);
    assert.equal(opts.refresh, true);
    assert.equal(opts.dryRun, true);
    assert.equal(opts.maxFields, 25);
    assert.deepEqual(opts.personas, ['Admin', 'Standard Rep']);
    assert.deepEqual(opts.types, ['fls', 'picklist']);
  });

  it('uses defaultObjects when only flags are passed', () => {
    const opts = parseGeneratorArgs(['--refresh', '--diff', '--regenerate'], ['Account', 'Contact']);
    assert.deepEqual(opts.objects, ['Account', 'Contact']);
    assert.equal(opts.diff, true);
    assert.equal(opts.refresh, true);
    assert.equal(opts.regenerate, true);
  });

  it('supports --object and --objects cleanly without flag leakage', () => {
    const opts = parseGeneratorArgs(['--object', 'Case', '--objects', 'Account,Contact', '--refresh'], []);
    assert.deepEqual(opts.objects, ['Case', 'Account', 'Contact']);
    assert.equal(opts.objects.includes('--refresh'), false);
  });
});
