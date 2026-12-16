(() => {
    'use strict';

    const filters = document.getElementById('stay-filters');
    if (!filters) return;

    document.body.classList.add('directory-enhanced');
    const sections = [...document.querySelectorAll('.directory-section')];
    const listings = new Map();
    const results = document.getElementById('stay-result-count');
    const locations = document.querySelector('.directory-locations');
    const noResults = document.getElementById('stay-no-results');

    for (const section of sections) {
        for (const card of section.querySelectorAll('.directory-card')) {
            const link = card.querySelector('h3 a');
            listings.set(card.dataset.propertyId, {
                card, section, title: link.textContent, path: link.pathname,
                area: section.dataset.location, type: card.dataset.unitType,
                amenities: new Set(card.dataset.amenities.split(' ')),
                button: card.querySelector('.directory-save'),
            });
        }
    }

    function filterListings() {
        const data = new FormData(filters);
        const area = data.get('area');
        const type = data.get('type');
        const search = data.get('search').trim().toLowerCase();
        const amenities = data.getAll('amenity');
        const visibleSections = new Set();
        let count = 0;
        for (const item of listings.values()) {
            const matches = (!area || area === item.area) && (!type || type === item.type)
                && (!search || item.title.toLowerCase().includes(search))
                && amenities.every(amenity => item.amenities.has(amenity));
            item.card.hidden = !matches;
            if (matches) {
                visibleSections.add(item.section);
                count += 1;
            }
        }
        const hasFilters = Boolean(area || type || search || amenities.length);
        for (const section of sections) {
            section.hidden = !visibleSections.has(section);
            if (hasFilters) {
                section.dataset.filtered = 'true';
                section.dataset.expanded = 'true';
            } else {
                delete section.dataset.filtered;
                delete section.dataset.expanded;
            }
        }
        locations.hidden = Boolean(area || type || search || amenities.length);
        noResults.hidden = count !== 0;
        results.textContent = `${count} ${count === 1 ? 'stay' : 'stays'} found`;
    }

    for (const button of document.querySelectorAll('.directory-view-all')) {
        button.addEventListener('click', () => {
            const section = button.closest('.directory-section');
            const expanded = section.dataset.expanded !== 'true';
            section.dataset.expanded = String(expanded);
            for (const control of section.querySelectorAll('.directory-view-all')) {
                control.setAttribute('aria-expanded', String(expanded));
                control.textContent = expanded ? `Show fewer stays in ${section.dataset.location}` : control.dataset.label;
            }
        });
    }

    filters.addEventListener('input', filterListings);
    filters.addEventListener('reset', () => requestAnimationFrame(filterListings));
    filters.addEventListener('submit', event => event.preventDefault());
    filters.hidden = false;
    filterListings();

    const dialog = document.getElementById('stay-shortlist');
    const form = document.getElementById('shortlist-form');
    const dock = document.getElementById('open-shortlist');
    const list = document.getElementById('shortlist-items');
    const empty = document.getElementById('shortlist-empty');
    const feedback = document.getElementById('shortlist-feedback');
    const error = document.getElementById('shortlist-error');
    const count = document.getElementById('shortlist-count');
    const maxSaved = 5;
    const storageKey = 'pwanistays.shortlist.v1';
    const saved = new Set();

    try {
        const stored = JSON.parse(localStorage.getItem(storageKey));
        if (Array.isArray(stored)) {
            for (const id of stored) {
                if (listings.has(id) && saved.size < maxSaved) saved.add(id);
            }
        }
    } catch {
        // Storage is optional. Keep the shortlist for this visit.
    }

    function updateShortlist() {
        count.textContent = String(saved.size);
        dock.hidden = saved.size === 0;
        empty.hidden = saved.size !== 0;
        form.hidden = saved.size === 0;
        for (const [id, item] of listings) {
            const selected = saved.has(id);
            item.button.setAttribute('aria-pressed', String(selected));
            item.button.textContent = selected ? 'Saved to shortlist' : 'Save to shortlist';
        }
        const items = [];
        for (const id of saved) {
            const { title, path, area } = listings.get(id);
            const row = document.createElement('li');
            const details = document.createElement('div');
            const link = document.createElement('a');
            const location = document.createElement('small');
            const remove = document.createElement('button');
            link.href = path;
            link.textContent = title;
            location.textContent = area;
            details.append(link, location);
            remove.type = 'button';
            remove.className = 'directory-quiet';
            remove.textContent = 'Remove';
            remove.setAttribute('aria-label', `Remove ${title} from shortlist`);
            remove.addEventListener('click', () => {
                toggleSaved(id);
                (list.querySelector('button') || document.getElementById('close-shortlist')).focus();
            });
            row.append(details, remove);
            items.push(row);
        }
        list.replaceChildren(...items);
    }

    function toggleSaved(id) {
        const item = listings.get(id);
        feedback.classList.remove('directory-feedback-visible');
        if (saved.delete(id)) {
            feedback.textContent = `${item.title} removed from your shortlist.`;
        } else if (saved.size < maxSaved) {
            saved.add(id);
            feedback.textContent = `${item.title} saved to your shortlist.`;
        } else {
            feedback.textContent = `You can save up to ${maxSaved} stays. Remove one to add another.`;
            feedback.classList.add('directory-feedback-visible');
            return;
        }
        try { localStorage.setItem(storageKey, JSON.stringify([...saved])); } catch { /* Optional. */ }
        updateShortlist();
    }

    for (const [id, item] of listings) {
        item.button.addEventListener('click', () => toggleSaved(id));
        item.button.hidden = false;
    }
    dock.addEventListener('click', () => {
        feedback.classList.remove('directory-feedback-visible');
        dialog.showModal();
    });
    document.getElementById('close-shortlist').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
        if (dock.hidden) filters.elements.search.focus();
    });
    form.addEventListener('input', () => { error.textContent = ''; });
    form.addEventListener('submit', event => {
        event.preventDefault();
        error.textContent = '';
        if (!saved.size) return;
        const { checkin, checkout, guests } = Object.fromEntries(new FormData(form));
        const { localISO, nights } = window.PwaniListings;
        if ((checkin || checkout) && (!checkin || !checkout
                || checkin < localISO(new Date()) || nights(checkin, checkout) < 1)) {
            error.textContent = 'Choose a check-in from today onward and a later check-out, or leave both dates blank.';
            return;
        }
        const stays = [...saved].map(id => {
            const { title, path } = listings.get(id);
            return `- ${title} — https://pwanistays.com${path}`;
        });
        const message = ['Hello PwaniStays! Please check rates and availability for these stays:', '',
            ...stays, '', `Dates: ${checkin ? `${checkin} to ${checkout}` : 'To be confirmed'}`,
            `Guests: ${guests || 'To be confirmed'}`].join('\n');
        const whatsapp = new URL('https://wa.me/254738544784');
        whatsapp.searchParams.set('text', message);
        window.location.href = whatsapp.href;
    });
    updateShortlist();
})();
