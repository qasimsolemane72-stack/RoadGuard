import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { filterReports } from '../../lib/filterReports.js';

describe('Report Filtering and Ordering Unit Tests', () => {
  const sampleReports = [
    {
      id: 'REP-001',
      location: 'Hazra Road near Ballygunge Phari',
      damage: 'Deep Pothole',
      severity: 'critical',
      status: 'open',
      created: 1000,
    },
    {
      id: 'REP-002',
      location: 'Sector V Salt Lake',
      damage: 'Alligator Cracking',
      severity: 'moderate',
      status: 'assigned',
      created: 2000,
    },
    {
      id: 'REP-003',
      location: 'Grand Trunk Road Shibpur',
      damage: 'Manhole Depression',
      severity: 'minor',
      status: 'resolved',
      created: 3000,
    },
    {
      id: 'REP-004',
      location: 'Park Circus Flyover ramp',
      damage: 'Longitudinal Joint Crack',
      severity: 'critical',
      status: 'repair',
      created: 4000,
    },
  ];

  it('should sort reports by created timestamp in descending order by default', () => {
    const res = filterReports(sampleReports);
    assert.equal(res.length, 4);
    assert.equal(res[0].id, 'REP-004'); // created: 4000
    assert.equal(res[1].id, 'REP-003'); // created: 3000
    assert.equal(res[2].id, 'REP-002'); // created: 2000
    assert.equal(res[3].id, 'REP-001'); // created: 1000
  });

  it('should filter reports by free-text search query across location, damage, and id', () => {
    const byLoc = filterReports(sampleReports, { search: 'Salt Lake' });
    assert.equal(byLoc.length, 1);
    assert.equal(byLoc[0].id, 'REP-002');

    const byDamage = filterReports(sampleReports, { search: 'Pothole' });
    assert.equal(byDamage.length, 1);
    assert.equal(byDamage[0].id, 'REP-001');

    const byId = filterReports(sampleReports, { search: 'REP-003' });
    assert.equal(byId.length, 1);
    assert.equal(byId[0].id, 'REP-003');
  });

  it('should filter reports strictly by severity level', () => {
    const critical = filterReports(sampleReports, { severity: 'critical' });
    assert.equal(critical.length, 2);
    assert.ok(critical.every((r) => r.severity === 'critical'));

    const minor = filterReports(sampleReports, { severity: 'minor' });
    assert.equal(minor.length, 1);
    assert.equal(minor[0].id, 'REP-003');
  });

  it('should filter reports strictly by workflow status', () => {
    const resolved = filterReports(sampleReports, { status: 'resolved' });
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].id, 'REP-003');

    const open = filterReports(sampleReports, { status: 'open' });
    assert.equal(open.length, 1);
    assert.equal(open[0].id, 'REP-001');
  });

  it('should handle multi-criteria compound filtering correctly', () => {
    const res = filterReports(sampleReports, {
      search: 'Flyover',
      severity: 'critical',
      status: 'repair',
    });
    assert.equal(res.length, 1);
    assert.equal(res[0].id, 'REP-004');
  });

  it('should return empty array when no reports match the criteria', () => {
    const res = filterReports(sampleReports, { search: 'NonExistentStreet' });
    assert.equal(res.length, 0);
  });
});
