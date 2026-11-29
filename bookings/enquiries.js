import { isoDay } from './metrics.js?v=9';
import { escapeHtml, number, today } from './report.js?v=9';

const sources = ['Website', 'WhatsApp', 'Referral', 'Social media', 'Other'];
const stages = ['New', 'Quoted', 'Closed'];
const site = 'https://pwanistays.com';
const propertyPath = /^\/stays\/[a-z0-9-]{1,64}\/$/;
const referencePattern = /^PSQ-[0-9A-F]{12}$/;
const fields = 'id,reference,received_on,guest_name,source,area,property_paths,check_in,check_out,guests,stage,booking_id,notes,revision';
const pageSize = 40;

export function parseShortlist(message) {
    const urls = message.matchAll(/https:\/\/pwanistays\.com\/stays\/[a-z0-9-]{1,64}\//g);
    const property_paths = [...new Set(Array.from(urls, match => match[0].slice(site.length)))].slice(0, 5);
    const reference = message.match(/^Enquiry ref:\s*(PSQ-[0-9A-F]{12})\s*$/m)?.[1] || '';
    const dates = message.match(/^Dates:\s*(\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})\s*$/m);
    const check_in = isoDay(dates?.[1]) || '';
    const check_out = isoDay(dates?.[2]) || '';
    const guests = Number(message.match(/^Guests:\s*(\d{1,3})\s*$/m)?.[1]);
    return {
        property_paths, reference,
        check_in: check_out > check_in ? check_in : '',
        check_out: check_in && check_out > check_in ? check_out : '',
        guests: guests >= 1 && guests <= 100 ? guests : '',
    };
}

const options = values => values.map(value => `<option>${escapeHtml(value)}</option>`).join('');

export const enquiriesPanel = `
    <div class="section-heading">
        <div><h2 id="enquiriesTitle">Guest enquiries</h2><p>Track real enquiries from first contact to a linked booking.</p></div>
        <div class="inline-actions">
            <button type="button" id="refreshEnquiries" class="secondary">Refresh</button>
            <button type="button" id="addEnquiry" disabled>New enquiry</button>
        </div>
    </div>
    <p id="enquiriesStatus" class="field-help" role="status"></p>
    <div id="enquiryControls" hidden>
        <div class="filter-bar enquiry-filters">
            <label class="field">Source <select id="enquirySource" aria-label="Source"><option value="">All sources</option>${options(sources)}</select></label>
            <label class="field">Area <select id="enquiryArea" aria-label="Area"><option value="">All areas</option></select></label>
            <label class="field">Stage <select id="enquiryStage" aria-label="Stage"><option value="">All stages</option>${options([...stages, 'Booked'])}</select></label>
        </div>
        <div id="enquiryMetrics" class="metric-grid" aria-label="Enquiry totals for the selected source and area"></div>
        <div id="enquiryResults"></div>
    </div>
    <dialog id="enquiryDialog" aria-labelledby="enquiryDialogTitle">
        <div class="dialog-heading"><h2 id="enquiryDialogTitle">New enquiry</h2><button type="button" id="cancelEnquiry" class="secondary">Cancel</button></div>
        <div class="dialog-body">
            <form id="enquiryForm">
                <details id="shortlistImport" class="returning">
                    <summary>Paste a WhatsApp shortlist</summary>
                    <label class="field">Shortlist message <textarea name="message" rows="4" maxlength="6000"></textarea></label>
                    <button type="button" id="applyShortlist" class="secondary">Fill details from message</button>
                    <p id="shortlistImportStatus" class="field-help" role="status"></p>
                </details>
                <div class="form-grid">
                    <label class="field">Received on <input type="date" name="received_on" required></label>
                    <label class="field">Guest name <input name="guest_name" maxlength="120" autocomplete="off"></label>
                    <label class="field">Source <select name="source" aria-label="Source">${options(sources)}</select></label>
                    <label class="field">Area <input name="area" maxlength="80" list="enquiryAreas" autocomplete="off"></label>
                    <label class="field">Stage <select name="stage" aria-label="Stage">${options(stages)}</select></label>
                    <label class="field">Guest count <input name="guests" type="number" min="1" max="100" step="1"></label>
                    <label class="field">Check-in <input name="check_in" type="date"></label>
                    <label class="field">Check-out <input name="check_out" type="date"></label>
                    <label class="field">Shortlist reference <input name="reference" maxlength="16" placeholder="PSQ-…" autocomplete="off"></label>
                    <label class="field wide">Requested property links <textarea name="property_paths" rows="2" maxlength="1000" placeholder="One PwaniStays property link per line"></textarea></label>
                    <label class="field wide">Link a booking number <input name="booking_id" maxlength="100" list="enquiryBookingNumbers" placeholder="e.g. PS172" autocomplete="off"></label>
                    <label class="field wide">Notes <textarea name="notes" rows="2" maxlength="1200"></textarea></label>
                </div>
                <datalist id="enquiryAreas"></datalist><datalist id="enquiryBookingNumbers"></datalist>
            </form>
        </div>
        <div class="dialog-footer"><p class="field-help">A linked booking counts as booked.</p><button type="submit" id="saveEnquiry" form="enquiryForm">Save enquiry</button><p id="enquiryError" class="error" role="alert"></p></div>
    </dialog>`;

function propertyPaths(raw) {
    const paths = [...new Set(raw.trim().split(/\s+/).filter(Boolean).map(value => {
        try {
            const url = new URL(value, site);
            return url.origin === site ? url.pathname : '';
        } catch { return ''; }
    }))];
    if (paths.length > 5 || paths.some(path => !propertyPath.test(path))) {
        throw new Error('Enter up to five PwaniStays property links, one per line.');
    }
    return paths;
}

function enquiryValues(form) {
    const read = name => form.elements[name].value.trim();
    const check_in = isoDay(read('check_in'));
    const check_out = isoDay(read('check_out'));
    if ((check_in || check_out) && (!check_in || !check_out || check_out <= check_in)) {
        throw new Error('Enter both dates with check-out after check-in, or leave both blank.');
    }
    const reference = read('reference').toUpperCase();
    if (reference && !referencePattern.test(reference)) throw new Error('Use the PSQ reference from the shortlist message.');
    return {
        check_in: check_in || null, check_out: check_out || null, reference: reference || null,
        received_on: read('received_on'), guest_name: read('guest_name'), source: read('source'),
        area: read('area'), guests: read('guests') ? Number(read('guests')) : null,
        stage: read('stage'), booking_id: read('booking_id') || null, notes: read('notes'),
        property_paths: propertyPaths(read('property_paths')),
    };
}

export function setupEnquiries(panel, client, currentBookings, openBooking) {
    const byId = id => panel.querySelector(`#${id}`);
    const controls = byId('enquiryControls');
    const add = byId('addEnquiry');
    const status = byId('enquiriesStatus');
    const refresh = byId('refreshEnquiries');
    const form = byId('enquiryForm');
    const dialog = byId('enquiryDialog');
    const save = byId('saveEnquiry');
    const cancel = byId('cancelEnquiry');
    const error = byId('enquiryError');
    const results = byId('enquiryResults');
    const source = byId('enquirySource');
    const area = byId('enquiryArea');
    const stage = byId('enquiryStage');
    const catalogue = new Map();
    let catalogueRequested = false;
    let rows = [];
    let loading = false;
    let loaded = false;
    let visible = pageSize;
    let editing = null;

    function render() {
        const cohort = rows.filter(row => (!source.value || source.value === row.source)
            && (!area.value || area.value === row.area));
        const booked = cohort.filter(row => row.booking_id).length;
        const quoted = cohort.filter(row => !row.booking_id && row.stage === 'Quoted').length;
        const metrics = [['Enquiries', number(cohort.length)], ['Open quotes', number(quoted)],
            ['Booked', number(booked)], ['Conversion', cohort.length ? `${number(booked / cohort.length * 100)}%` : '—']];
        byId('enquiryMetrics').innerHTML = metrics.map(([name, value]) =>
            `<div class="metric"><h3>${name}</h3><strong>${value}</strong></div>`).join('');
        const selected = cohort.filter(row => !stage.value || (row.booking_id ? 'Booked' : row.stage) === stage.value);
        if (!selected.length) {
            results.innerHTML = `<p class="empty">${rows.length ? 'No enquiries match these filters.' : 'Log an enquiry to start tracking quotes and bookings.'}</p>`;
            return;
        }
        const list = selected.slice(0, visible).map(row => {
            const name = escapeHtml(row.guest_name || row.reference || 'Guest enquiry');
            const state = row.booking_id ? 'Booked' : row.stage;
            const badge = { New: 0, Quoted: 1, Booked: 2, Closed: 3 }[state];
            const links = row.property_paths.filter(path => propertyPath.test(path)).map(path =>
                `<a href="${escapeHtml(path)}">${escapeHtml(catalogue.get(path)?.title || path.split('/')[2].replaceAll('-', ' '))}</a>`).join(' · ');
            const dates = row.check_in ? `${row.check_in} to ${row.check_out}` : '';
            return `<li class="enquiry-record">
                <div><h3>${name}</h3><p>${[row.received_on, row.source, row.area, dates, row.guests && `${row.guests} guests`].filter(Boolean).map(escapeHtml).join(' · ')}</p>
                ${links ? `<p class="enquiry-properties">${links}</p>` : ''}</div>
                <div class="inline-actions"><span class="badge badge-${badge}">${state}</span>
                ${row.booking_id ? `<button type="button" class="secondary" data-enquiry-booking="${escapeHtml(row.booking_id)}">${escapeHtml(row.booking_id)}</button>` : ''}
                <button type="button" class="secondary" data-enquiry-edit="${escapeHtml(row.id)}" aria-label="Edit enquiry for ${name}">Edit</button></div>
            </li>`;
        });
        results.innerHTML = `<ul class="enquiry-list">${list.join('')}</ul>${selected.length > visible
            ? '<button type="button" id="moreEnquiries" class="secondary">Show more enquiries</button>' : ''}`;
    }

    async function load() {
        if (loading) return;
        loading = true;
        refresh.disabled = add.disabled = true;
        status.textContent = 'Loading enquiries…';
        try {
            const access = await client.rpc('is_pwanistays_admin');
            if (access.error) throw access.error;
            if (access.data !== true) {
                controls.hidden = true;
                status.textContent = 'Only approved Booking Manager staff can view enquiries.';
                return;
            }
            const records = [];
            const size = 500;
            for (let offset = 0; ; offset += size) {
                const { data, error: readError } = await client.from('booking_enquiries').select(fields)
                    .order('received_on', { ascending: false }).order('id').range(offset, offset + size - 1);
                if (readError) throw readError;
                records.push(...data);
                if (data.length < size) break;
            }
            rows = records;
            const selectedArea = area.value;
            const areas = [...new Set(rows.map(row => row.area).filter(Boolean))].sort();
            area.replaceChildren(new Option('All areas', ''), ...areas.map(name => new Option(name)));
            if (areas.includes(selectedArea)) area.value = selectedArea;
            loaded = true;
            controls.hidden = false;
            add.disabled = false;
            status.textContent = '';
            render();
        } catch (cause) {
            controls.hidden = true;
            status.textContent = ['42P01', 'PGRST205'].includes(cause?.code)
                ? 'The Enquiries tab needs its database setup before you can use it.'
                : 'Could not load enquiries. Try Refresh.';
        } finally {
            loading = false;
            refresh.disabled = false;
        }
    }

    function edit(record = null) {
        editing = record;
        form.reset();
        form.elements.received_on.value = today();
        form.elements.source.value = 'WhatsApp';
        for (const [key, value] of Object.entries(record || {})) {
            if (form.elements[key]) form.elements[key].value = key === 'property_paths'
                ? value.map(path => site + path).join('\n') : value ?? '';
        }
        const areas = new Set([...rows.map(row => row.area), ...Array.from(catalogue.values(), item => item.area)].filter(Boolean));
        byId('enquiryAreas').replaceChildren(...[...areas].sort().map(name => new Option(name)));
        byId('enquiryBookingNumbers').replaceChildren(...currentBookings().map(booking => new Option(String(booking.id))));
        byId('enquiryDialogTitle').textContent = record ? 'Edit enquiry' : 'New enquiry';
        byId('shortlistImport').open = false;
        byId('shortlistImportStatus').textContent = '';
        error.textContent = '';
        dialog.showModal();
    }

    byId('applyShortlist').addEventListener('click', () => {
        const parsed = parseShortlist(form.elements.message.value);
        const notice = byId('shortlistImportStatus');
        if (!parsed.property_paths.length) {
            notice.textContent = 'Paste a shortlist message with at least one PwaniStays property link.';
            return;
        }
        form.elements.property_paths.value = parsed.property_paths.map(path => site + path).join('\n');
        for (const field of ['reference', 'check_in', 'check_out', 'guests']) {
            if (parsed[field]) form.elements[field].value = parsed[field];
        }
        if (parsed.reference) form.elements.source.value = 'Website';
        const regions = new Set(parsed.property_paths.map(path => catalogue.get(path)?.area));
        if (regions.size === 1 && !regions.has(undefined)) form.elements.area.value = [...regions][0];
        form.elements.message.value = '';
        notice.textContent = `${parsed.property_paths.length} ${parsed.property_paths.length === 1 ? 'stay' : 'stays'} added. Review the details before saving.`;
    });

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (save.disabled) return;
        error.textContent = '';
        try {
            const values = enquiryValues(form);
            save.disabled = cancel.disabled = true;
            let query = client.from('booking_enquiries');
            query = editing ? query.update({ ...values, revision: editing.revision + 1 })
                .eq('id', editing.id).eq('revision', editing.revision) : query.insert(values);
            const { data, error: writeError } = await query.select('id').maybeSingle();
            if (writeError) {
                if (writeError.code === '23505') throw new Error('That shortlist reference or booking number is already linked to an enquiry.');
                if (writeError.code === '23503') throw new Error('Booking number not found. Check the ID in the Bookings tab.');
                throw new Error('Could not save the enquiry. Try again.');
            }
            if (!data) throw new Error('This enquiry changed since you opened it. Refresh before editing again.');
            dialog.close();
            await load();
        } catch (cause) {
            error.textContent = cause instanceof Error ? cause.message : 'Could not save the enquiry. Try again.';
        } finally {
            save.disabled = cancel.disabled = false;
        }
    });

    dialog.addEventListener('cancel', event => { if (save.disabled) event.preventDefault(); });
    cancel.addEventListener('click', () => dialog.close());
    add.addEventListener('click', () => edit());
    refresh.addEventListener('click', load);
    for (const control of [source, area, stage]) {
        control.addEventListener('change', () => { visible = pageSize; render(); });
    }
    results.addEventListener('click', async event => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.id === 'moreEnquiries') {
            visible += pageSize;
            render();
        } else if (button.dataset.enquiryEdit) {
            const row = rows.find(item => item.id === button.dataset.enquiryEdit);
            if (row) edit(row);
        } else if (button.dataset.enquiryBooking) {
            if (!await openBooking(button.dataset.enquiryBooking)) {
                status.textContent = 'Could not open that booking. Check the Bookings tab and try again.';
            }
        }
    });
    return () => {
        if (!catalogueRequested) {
            catalogueRequested = true;
            fetch('/catalogue/properties.json').then(response => response.ok ? response.json() : null).then(data => {
                for (const row of data?.properties || []) {
                    const path = row.url.startsWith(site + '/') ? row.url.slice(site.length) : '';
                    if (propertyPath.test(path)) catalogue.set(path, { title: row.title, area: row.location });
                }
                if (loaded) render();
            }).catch(() => { /* Listing links remain usable without a catalogue lookup. */ });
        }
        if (!loaded) load();
    };
}
