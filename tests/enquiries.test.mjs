import assert from 'node:assert/strict';
import test from 'node:test';
import { parseShortlist } from '../bookings/enquiries.js';

test('WhatsApp shortlist import keeps canonical stays, a valid request reference and travel details', () => {
    const message = `Hello PwaniStays!
- Studio — https://pwanistays.com/stays/nyali-studio/
- Same stay with dates — https://pwanistays.com/stays/nyali-studio/?guests=4
- Villa — https://pwanistays.com/stays/diani-villa/
Dates: 2027-01-03 to 2027-01-08
Guests: 4
Enquiry ref: PSQ-001122AABBCC`;
    assert.deepEqual(parseShortlist(message), {
        property_paths: ['/stays/nyali-studio/', '/stays/diani-villa/'], reference: 'PSQ-001122AABBCC',
        check_in: '2027-01-03', check_out: '2027-01-08', guests: 4,
    });
});

test('WhatsApp import discards external links, an invalid reference and impossible dates', () => {
    const message = `https://pwanistays.com.example.org/stays/fake/ https://example.org/stays/fake/
Dates: 2027-02-30 to 2027-03-03
Guests: 101
Enquiry ref: PSQ-123`;
    assert.deepEqual(parseShortlist(message), {
        property_paths: [], reference: '', check_in: '', check_out: '', guests: '',
    });
});
