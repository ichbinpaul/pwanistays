const project = 'https://aanyrtsfeeynykskwxen.supabase.co';
const publishableKey = 'sb_publishable_jda30uQX9ZzR_V8CzkeERw_nfx-QWkD';
const db = window.supabase?.createClient(project, publishableKey);
const bucket = 'pwani-property-drafts';
const byId = id => document.getElementById(id);
const editor = byId('editor');
const form = editor.elements;
const filesInput = byId('photos');
const fields = byId('editorFields');
const photoList = byId('photoList');
const savedList = byId('draftList');
const pageSize = 20;
const formats = {
    jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', avif: 'image/avif',
    gif: 'image/gif', heic: 'image/heic', heif: 'image/heif',
};
let user;
let current;
let newPhotos = [];
let supplied = new Map();
let uploaded = new Set();
let previewUrls = [];
let offset = 0;
let busy = false;

function message(id, text, error = false) {
    const target = byId(id);
    target.textContent = text;
    target.classList.toggle('error', error);
}

function checked(result) {
    if (result.error) throw result.error;
    return result.data;
}

function textFields() {
    const values = Object.fromEntries(['title', 'area', 'notes', 'caption'].map(name => [name, form[name].value.trim()]));
    if (Object.values(values).some(value => !value)) throw new Error('Complete the property details and caption.');
    return values;
}

function setBusy(value) {
    busy = value;
    fields.disabled = byId('newDraft').disabled = byId('signOut').disabled = value;
    savedList.querySelectorAll('button').forEach(button => { button.disabled = value; });
    byId('more').disabled = value;
}

function photoPhase() {
    return current ? Object.entries(current.files).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
        : newPhotos.map((photo, index) => [String(index), photo]);
}

function button(label, action, aria = label) {
    const result = document.createElement('button');
    result.type = 'button';
    result.className = 'secondary';
    result.textContent = label;
    result.setAttribute('aria-label', aria);
    result.addEventListener('click', action);
    return result;
}

function drawPhotos() {
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls = [];
    const photos = photoPhase();
    photoList.replaceChildren(...photos.map(([key, photo], index) => {
        const item = document.createElement('li');
        const local = current ? supplied.get(photo.sha) : photo.file;
        if (local && !['image/heic', 'image/heif'].includes(photo.mime)) {
            const thumb = document.createElement('img');
            const url = URL.createObjectURL(local);
            previewUrls.push(url);
            thumb.className = 'photo-thumb';
            thumb.src = url;
            thumb.alt = '';
            thumb.loading = 'lazy';
            thumb.addEventListener('error', () => thumb.remove(), { once: true });
            item.append(thumb);
        }
        const text = document.createElement('div');
        text.className = 'photo-name';
        text.textContent = photo.name;
        const detail = document.createElement('small');
        detail.textContent = current
            ? (uploaded.has(key) || current.ready_at ? 'Saved' : 'Waiting for original')
            : `${index + 1} of ${photos.length}`;
        text.append(detail);
        item.append(text);
        if (current && (uploaded.has(key) || current.ready_at)) {
            item.append(button('Get original', () => getOriginal(key, photo.name), `Get original ${photo.name}`));
        } else if (!current) {
            item.append(button('Remove', () => {
                newPhotos.splice(index, 1);
                drawPhotos();
            }, `Remove ${photo.name}`));
        }
        return item;
    }));
    byId('picker').hidden = Boolean(current?.ready_at);
    byId('pickerText').textContent = current ? 'Select originals to finish' : 'Choose photos';
    byId('photoCount').textContent = current
        ? `${current.ready_at ? photos.length : uploaded.size} of ${photos.length} originals saved`
        : photos.length ? `${photos.length} selected` : '';
    byId('save').textContent = current?.ready_at ? 'Save caption and details' : 'Save to Supabase';
}

function fileInfo(file) {
    const suffix = file.name.split('.').at(-1).toLowerCase();
    const ext = suffix === 'jpeg' ? 'jpg' : suffix;
    if (!Object.hasOwn(formats, ext) || file.size <= 0 || file.size > 50 * 1024 * 1024) return null;
    return { ext, mime: formats[ext], size: file.size, name: file.name, file };
}

async function checksum(file) {
    const data = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
    return Array.from(data, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function selectedFiles() {
    if (busy) return;
    const selection = Array.from(filesInput.files);
    filesInput.value = '';
    if (!selection.length) return;
    const usable = selection.map(fileInfo).filter(Boolean);
    const errors = selection.length - usable.length;
    if (!current) {
        newPhotos.push(...usable);
        drawPhotos();
        message('progressText', errors ? `${errors} file(s) could not be added. Check their format and size.` : '', Boolean(errors));
        return;
    }
    setBusy(true);
    try {
        const waiting = new Set(photoPhase().filter(([key]) => !uploaded.has(key)).map(([, photo]) => photo.sha));
        for (const photo of usable) {
            const sha = await checksum(photo.file);
            if (waiting.has(sha)) supplied.set(sha, photo.file);
        }
        drawPhotos();
        const remaining = photoPhase().filter(([key, photo]) => !uploaded.has(key) && !supplied.has(photo.sha)).length;
        message('progressText', remaining ? `Select ${remaining} more original photo(s).` : 'Ready to finish. Tap Save to Supabase.');
    } catch {
        message('progressText', 'The photos could not be read. Try selecting them again.', true);
    } finally {
        setBusy(false);
    }
}

function generateCaption() {
    if (![form.title, form.area, form.notes].every(input => input.reportValidity())) return;
    const title = form.title.value.trim();
    const area = form.area.value.trim();
    const notes = form.notes.value.trim();
    const lines = notes.split(/\n+/).map(line => line.trim()).filter(Boolean);
    const facts = lines.length === 1 ? notes.split(/[,;]\s+/) : lines;
    const highlights = facts.map(line => line.replace(/^\s*(?:[-*•]|\d+\.)\s+/, '').trim()).filter(Boolean);
    const summary = highlights.length > 1
        ? 'Property highlights\n' + highlights.map(line => '• ' + line.charAt(0).toUpperCase() + line.slice(1)).join('\n')
        : notes.charAt(0).toUpperCase() + notes.slice(1).replace(/[.!?]$/, '') + (/[!?]$/.test(notes) ? notes.at(-1) : '.');
    const heading = title.toLowerCase().includes(area.toLowerCase()) ? title : `${title} in ${area}`;
    form.caption.value = `${heading}\n\n${summary}\n\nMessage PwaniStays with your dates and guest count to enquire.`;
    form.caption.focus();
}

function openEditor(draft = null) {
    current = draft;
    newPhotos = [];
    supplied = new Map();
    uploaded = new Set();
    editor.reset();
    if (draft) {
        for (const name of ['title', 'area', 'notes', 'caption']) form[name].value = draft[name];
    }
    byId('editorTitle').textContent = draft ? 'Property upload' : 'New upload';
    byId('newDraft').hidden = !draft;
    byId('progress').hidden = true;
    message('progressText', '');
    drawPhotos();
}

async function listUploaded() {
    const names = new Set();
    const prefix = `${user.id}/${current.id}`;
    for (let start = 0; ; start += 100) {
        const response = checked(await db.storage.from(bucket).list(prefix, {
            limit: 100, offset: start, sortBy: { column: 'name', order: 'asc' },
        }));
        for (const row of response) {
            const expected = current.files[row.name];
            if (expected && Number(row.metadata?.size) === expected.size && row.metadata?.mimetype === expected.mime) {
                names.add(row.name);
            }
        }
        if (response.length < 100) return names;
    }
}

async function loadDrafts(reset = true) {
    const start = reset ? 0 : offset;
    const rows = checked(await db.from('property_upload_drafts')
        .select('id,title,area,notes,caption,files,ready_at').order('created_at', { ascending: false })
        .order('id', { ascending: false }).range(start, start + pageSize - 1));
    if (reset) savedList.replaceChildren();
    for (const draft of rows) {
        const li = document.createElement('li');
        const open = button(draft.title, () => showDraft(draft));
        const detail = document.createElement('small');
        detail.textContent = `${draft.area} · ${Object.keys(draft.files).length} photos · ${draft.ready_at ? 'Saved' : 'Upload incomplete'}`;
        open.append(detail);
        open.disabled = busy;
        li.append(open);
        savedList.append(li);
    }
    offset = start + rows.length;
    byId('more').hidden = rows.length < pageSize;
}

async function showDraft(draft) {
    if (busy) return;
    openEditor(draft);
    setBusy(true);
    try {
        if (!draft.ready_at) uploaded = await listUploaded();
        drawPhotos();
        form.title.focus();
    } catch {
        message('progressText', 'Saved files could not be checked. Reopen the draft to try again.', true);
    } finally {
        setBusy(false);
    }
}

async function getOriginal(key, filename) {
    try {
        const original = checked(await db.storage.from(bucket).createSignedUrl(`${user.id}/${current.id}/${key}`, 60, { download: filename }));
        const download = document.createElement('a');
        download.href = original.signedUrl;
        download.rel = 'noreferrer';
        download.click();
    } catch {
        message('progressText', 'Could not open that original. Try again.', true);
    }
}

async function makeDraft(details) {
    if (!newPhotos.length) throw new Error('Select at least one original photo.');
    const planned = {};
    const local = new Map();
    for (const [index, photo] of newPhotos.entries()) {
        const { file, ext, name, size, mime } = photo;
        message('progressText', `Preparing photo ${index + 1} of ${newPhotos.length}…`);
        const sha = await checksum(file);
        const key = String(index + 1).padStart(6, '0') + '.' + ext;
        local.set(sha, file);
        planned[key] = { name, size, mime, sha };
    }
    current = { id: crypto.randomUUID(), files: planned, ready_at: null, creating: true, ...details };
    supplied = local;
    byId('newDraft').hidden = false;
    byId('editorTitle').textContent = 'Property upload';
    drawPhotos();
}

async function createDraft(details) {
    // Reuse the ID if the phone lost its connection after Supabase inserted the row.
    const previous = checked(await db.from('property_upload_drafts').select('id').eq('id', current.id).maybeSingle());
    if (!previous) {
        checked(await db.from('property_upload_drafts').insert({ id: current.id, files: current.files, ...details }));
    }
    current.creating = false;
}

async function save(event) {
    event.preventDefault();
    if (busy) return;
    let details;
    try {
        details = textFields();
        if (!current && !newPhotos.length) throw new Error('Select at least one original photo.');
    } catch (error) {
        message('progressText', error.message, true);
        return;
    }
    setBusy(true);
    const progress = byId('progress');
    try {
        if (!current) await makeDraft(details);
        if (current.creating) await createDraft(details);
        checked(await db.from('property_upload_drafts').update(details).eq('id', current.id).select('id').single());
        Object.assign(current, details);
        if (!current.ready_at) {
            uploaded = await listUploaded();
            const photos = photoPhase();
            progress.hidden = false;
            progress.max = photos.length;
            progress.value = uploaded.size;
            for (const [key, photo] of photos) {
                if (uploaded.has(key) || !supplied.has(photo.sha)) continue;
                message('progressText', `Uploading photo ${uploaded.size + 1} of ${photos.length}…`);
                checked(await db.storage.from(bucket).upload(`${user.id}/${current.id}/${key}`, supplied.get(photo.sha),
                    { contentType: photo.mime, upsert: false }));
                uploaded.add(key);
                progress.value = uploaded.size;
            }
            if (uploaded.size === photos.length) {
                current.ready_at = checked(await db.rpc('finish_property_upload', { draft_id: current.id }));
            }
        }
        if (current.ready_at) {
            supplied.clear();
            newPhotos = [];
            message('progressText', 'Saved. Your caption and all original photos are in Supabase.');
        } else {
            message('progressText', 'Draft saved. Select the remaining originals to finish.');
        }
        drawPhotos();
        await loadDrafts().catch(() => message('notice', 'Saved uploads could not be refreshed. Reload to see the list.', true));
    } catch {
        drawPhotos();
        message('progressText', 'The save stopped. Tap Save to Supabase to retry. Photos already saved will be skipped.', true);
    } finally {
        setBusy(false);
    }
}

async function openWorkspace() {
    if (!db) {
        message('notice', 'The sign-in service did not load. Refresh and try again.', true);
        return;
    }
    try {
        user = checked(await db.auth.getSession()).session?.user;
        byId('signIn').hidden = Boolean(user);
        byId('signOut').hidden = !user;
        byId('workspace').hidden = true;
        if (!user) {
            message('notice', '');
            return;
        }
        if (!checked(await db.rpc('is_pwanistays_admin'))) {
            message('notice', 'This account does not have access to property uploads.', true);
            return;
        }
        await loadDrafts();
        openEditor();
        byId('workspace').hidden = false;
        message('notice', '');
    } catch (error) {
        const missing = ['42P01', 'PGRST205'].includes(error.code);
        message('notice', missing ? 'The private upload inbox needs Supabase setup.' : 'Could not open your uploads. Refresh and try again.', true);
    }
}

byId('signIn').addEventListener('submit', async event => {
    event.preventDefault();
    const login = event.currentTarget;
    const submit = login.querySelector('button');
    submit.disabled = true;
    try {
        checked(await db.auth.signInWithPassword({ email: login.email.value.trim(), password: login.password.value }));
        login.reset();
        await openWorkspace();
    } catch {
        message('notice', 'Sign-in failed. Check your Booking Manager email and password.', true);
    } finally {
        submit.disabled = false;
    }
});
byId('signOut').addEventListener('click', async () => {
    try {
        checked(await db.auth.signOut({ scope: 'local' }));
        openEditor();
        savedList.replaceChildren();
        await openWorkspace();
    } catch {
        message('notice', 'Could not sign out. Try again.', true);
    }
});
byId('newDraft').addEventListener('click', () => { openEditor(); form.title.focus(); });
byId('more').addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    try {
        await loadDrafts(false);
    } catch {
        message('notice', 'Could not load older uploads.', true);
    } finally {
        setBusy(false);
    }
});
byId('copyCaption').addEventListener('click', async () => {
    if (!form.caption.value.trim()) return;
    try {
        await navigator.clipboard.writeText(form.caption.value);
        message('progressText', 'Caption copied.');
    } catch {
        form.caption.select();
        message('progressText', 'Caption selected. Use your phone’s Copy option.');
    }
});
byId('generate').addEventListener('click', generateCaption);
filesInput.addEventListener('change', selectedFiles);
editor.addEventListener('submit', save);
openWorkspace();
