import assert from 'node:assert/strict';
import { test } from 'node:test';
import { websiteDemand } from '../bookings/listing-demand.js';

test('website demand keeps identically named listings separate and counts the Nairobi check-in cohort', () => {
    const listings = new Map([
        ['a', { id: 'a', title: 'Ocean View', location: 'Nyali' }],
        ['b', { id: 'b', title: 'Ocean View', location: 'Nyali' }],
    ]);
    const stays = [
        { id: 'PS1', property_id: 'a', check_in: '2026-09-01', status: 'Complete', location: 'Mombasa' },
        { id: 'PS2', property_id: 'a', check_in: '2026-11-29', status: 'complete', location: 'Nyali' },
        { id: 'PS3', property_id: 'b', check_in: '2026-10-12', status: ' Complete ', location: 'nyali' },
        { id: 'PS4', property_id: null, check_in: '2026-11-27', status: 'Complete', location: 'Diani' },
        { id: 'PS5', property_id: 'old-listing', check_in: '2026-11-27', status: 'Complete', location: 'diani' },
        { id: 'PS6', property_id: 'b', check_in: '2026-08-31', status: 'Complete' },
        { id: 'PS7', property_id: 'b', check_in: '2026-11-30', status: 'Complete' },
        { id: 'PS8', property_id: 'b', check_in: '2026-11-29', status: 'In Progress' },
        { id: 'PS9', property_id: 'b', check_in: '2026-11-29', status: 'Pending' },
        { id: 'PS10', property_id: 'b', check_in: '2026-09-31', status: 'Complete' },
    ];
    const result = websiteDemand(stays, listings, '2026-11-29');
    assert.deepEqual(result.units.map(row => [row.listing.id, row.stays]), [['a', 2], ['b', 1]]);
    assert.deepEqual(result.areas, [
        { label: 'Nyali', stays: 3, linked: 3 },
        { label: 'Diani', stays: 2, linked: 0 },
    ]);
    assert.equal(result.linked, 3);
    assert.equal(result.unavailable, 1);
    assert.deepEqual(result.unlinked.map(row => row.id), ['PS4']);
});
