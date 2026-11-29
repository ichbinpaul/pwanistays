import { bookingLocation, groupLabel, isoDay } from './metrics.js?v=9';
import { escapeHtml, number, today } from './report.js?v=9';

export async function readWebsiteListings(client, records) {
    try {
        if (records.length) {
            if (!Object.hasOwn(records[0], 'property_id')) return { state: 'setup' };
        } else {
            const { error } = await client.from('bookings').select('property_id').limit(0);
            if (error?.code === '42703') return { state: 'setup' };
            if (error) throw error;
        }

        const rows = [];
        const pageSize = 500;
        for (let offset = 0; ; offset += pageSize) {
            const { data, error } = await client.from('properties').select('id,title,location')
                .eq('is_active', true).order('id').range(offset, offset + pageSize - 1);
            if (error) throw error;
            rows.push(...data);
            if (data.length < pageSize) break;
        }

        const slugs = await fetch('/catalogue/property-slugs.json')
            .then(response => response.ok ? response.json() : null)
            .then(data => data?.slugs ?? {}).catch(() => ({}));
        const label = row => `${row.location || 'Other'} · ${row.title || 'Untitled listing'}`;
        rows.sort((a, b) => label(a).localeCompare(label(b)) || a.id.localeCompare(b.id));
        const byId = new Map(rows.map(row => {
            const slug = slugs[row.id];
            const path = typeof slug === 'string' && /^[a-z0-9-]{1,100}$/.test(slug) ? `/stays/${slug}/` : '';
            return [row.id, { ...row, path, label: label(row), reference: path ? slug : row.id.slice(0, 8) }];
        }));
        return { state: 'ready', byId };
    } catch {
        return { state: 'unavailable' };
    }
}

export function setupWebsiteListingField(form, getListings) {
    const wrapper = form.querySelector('#websiteListingFields');
    const search = form.elements.listing_search;
    const select = form.elements.property_id;
    const link = form.querySelector('#openWebsiteListing');

    function updateLink() {
        const path = getListings().byId?.get(select.value)?.path;
        link.hidden = !path;
        if (path) link.href = path;
        else link.removeAttribute('href');
    }

    function populate(selected) {
        const { byId } = getListings();
        if (!byId) return;
        const query = search.value.trim().toLowerCase();
        const rows = [...byId.values()];
        const labels = new Map();
        for (const { label } of rows) labels.set(label, (labels.get(label) ?? 0) + 1);
        select.replaceChildren(new Option('No website listing linked', ''));
        if (selected && !byId.has(selected)) {
            select.add(new Option('Previously linked listing (currently unavailable)', selected));
        }
        for (const listing of rows) {
            if (listing.id !== selected && !`${listing.label} ${listing.reference}`.toLowerCase().includes(query)) continue;
            const suffix = labels.get(listing.label) > 1 ? ` · ${listing.reference}` : '';
            select.add(new Option(listing.label + suffix, listing.id));
        }
        select.value = selected;
        form.querySelector('#listingSearchStatus').textContent =
            query && select.options.length === (selected ? 2 : 1) ? 'No additional matches.' : '';
        updateLink();
    }

    search.addEventListener('input', () => populate(select.value));
    select.addEventListener('change', () => {
        const listing = getListings().byId?.get(select.value);
        if (listing && !form.dataset.id) {
            if (!form.elements.unit_name.value.trim()) form.elements.unit_name.value = listing.title ?? '';
            if (!form.elements.location.value.trim()) form.elements.location.value = listing.location ?? '';
        }
        updateLink();
    });
    return selected => {
        const enabled = getListings().state === 'ready';
        wrapper.hidden = select.disabled = !enabled;
        search.value = '';
        if (enabled) populate(selected ?? '');
    };
}

export function websiteDemand(bookings, listings, end = today()) {
    const start = new Date(Date.parse(end) - 89 * 86400000).toISOString().slice(0, 10);
    const units = new Map();
    const areas = new Map();
    const unlinked = [];
    let linked = 0;
    let unavailable = 0;
    for (const booking of bookings) {
        const checkIn = isoDay(booking.check_in);
        if (groupLabel(booking.status).toLowerCase() !== 'complete' || !checkIn || checkIn < start || checkIn > end) continue;
        const listing = listings.get(booking.property_id);
        const area = groupLabel(listing?.location || bookingLocation(booking.unit_name, booking.location), 'Unknown');
        const locationKey = area.toLowerCase();
        const location = areas.get(locationKey) ?? { label: area, stays: 0, linked: 0 };
        location.stays++;
        if (listing) {
            linked++;
            location.linked++;
            const unit = units.get(listing.id) ?? { listing, label: listing.title, stays: 0 };
            unit.stays++;
            units.set(listing.id, unit);
        } else if (booking.property_id) {
            unavailable++;
        } else {
            unlinked.push(booking);
        }
        areas.set(locationKey, location);
    }

    const byStays = (a, b) => b.stays - a.stays || (a.label ?? '').localeCompare(b.label ?? '');
    return { linked, unavailable, unlinked, units: [...units.values()].sort(byStays), areas: [...areas.values()].sort(byStays) };
}

function unitLink(listing) {
    const title = escapeHtml(listing.title || 'Untitled listing');
    return listing.path ? `<a href="${listing.path}" target="_blank" rel="noopener">${title}</a>` : title;
}

export function drawWebsiteDemand(output, bookings, listings) {
    if (output.querySelector('details')) {
        output.dataset.reviewOpen = String(output.querySelector('details').open);
    }
    if (listings.state !== 'ready' || !bookings) {
        const message = {
            loading: 'Loading booking and listing data…',
            setup: 'Website listing links are awaiting database setup.',
            unavailable: 'The website catalogue could not be loaded. Refresh bookings to try again.',
        };
        output.innerHTML = `<p class="empty">${message[listings.state] ?? message.unavailable}</p>`;
        return;
    }

    const { linked, unavailable, unlinked, units, areas } = websiteDemand(bookings, listings.byId);
    output.innerHTML = `
        <p class="field-help">${number(linked)} linked to active listings · ${number(unlinked.length)} unlinked${unavailable ? ` · ${number(unavailable)} linked to unavailable listings` : ''}</p>
        <div class="demand-grid">
            <div class="table-wrap" role="region" tabindex="0" aria-label="Website units by completed stays">
                <table><caption>Top website units</caption><thead><tr><th scope="col">Listing</th><th scope="col">Stays</th></tr></thead>
                <tbody>${units.slice(0, 10).map(({ listing, stays }) => `
                    <tr><th scope="row">${unitLink(listing)}<small>${escapeHtml(listing.location)} · ${escapeHtml(listing.reference)}</small></th><td>${number(stays)}</td></tr>`).join('')
                    || '<tr><td colspan="2">No active listings have linked stays in this period.</td></tr>'}</tbody></table>
            </div>
            <div class="table-wrap" role="region" tabindex="0" aria-label="Locations by completed stays">
                <table><caption>Demand by location</caption><thead><tr><th scope="col">Location</th><th scope="col">Stays</th><th scope="col">Linked</th></tr></thead>
                <tbody>${areas.map(area => `
                    <tr><th scope="row">${escapeHtml(area.label)}</th><td>${number(area.stays)}</td><td>${number(area.linked)}</td></tr>`).join('')
                    || '<tr><td colspan="3">No completed stays in this period.</td></tr>'}</tbody></table>
            </div>
        </div>
        ${unlinked.length ? `<details class="report-notes"${output.dataset.reviewOpen === 'true' ? ' open' : ''}><summary>Link recent bookings (${number(unlinked.length)})</summary>
            <ul class="demand-unlinked">${unlinked.map(booking => `
                <li><span>${escapeHtml(booking.id)} · ${escapeHtml(groupLabel(booking.unit_name, 'N/A'))} · ${escapeHtml(bookingLocation(booking.unit_name, booking.location) || 'Unknown location')} · ${isoDay(booking.check_in)}</span>
                    <button class="secondary" type="button" data-booking-id="${escapeHtml(booking.id)}" aria-label="Link booking ${escapeHtml(booking.id)}">Link</button></li>`).join('')}</ul></details>` : ''}`;
}
