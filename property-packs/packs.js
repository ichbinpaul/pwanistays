const areas = ['Bamburi', 'Diani', 'Kikambala', 'Kilifi', 'Malindi', 'Mombasa', 'Mtwapa', 'Nyali', 'Shanzu', 'Vipingo', 'Watamu'];
const categories = [
    ['studios', 'Studios'], ['1_bedrooms', '1 bedroom'], ['2_bedrooms', '2 bedrooms'],
    ['3_bedrooms', '3 bedrooms'], ['4_bedrooms', '4 bedrooms'], ['5_bedrooms', '5 bedrooms'], ['villas', 'Villas'],
];
const photoExtensions = new Set(['jpeg', 'png', 'webp', 'avif', 'gif', 'heif', 'heic']);
const maxPhotoBytes = 50 * 1024 * 1024;
const maxPackBytes = 2 * 1024 ** 3;
const byId = id => document.getElementById(id);
const form = byId('packForm');
const fields = form.elements;
const photos = [];
let readyFile;
let downloadUrl;

for (const area of areas) fields.area.add(new Option(area, area.toLowerCase()));
for (const [folder, label] of categories) fields.category.add(new Option(label, folder));

function folderPart(text) {
    return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
        .replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48).replace(/_$/, '');
}

function message(text, error = false) {
    const element = byId('packStatus');
    element.textContent = text;
    element.classList.toggle('error', error);
}

function clearPack() {
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = readyFile = undefined;
    byId('download').removeAttribute('href');
    byId('delivery').hidden = true;
    message('');
}

function updateFolderHint() {
    const { area, category, host } = fields;
    const name = folderPart(host.value);
    byId('folderHint').textContent = area.value && category.value && name
        ? `Windows folder: ${area.value}\\${category.value}\\unit…_${name}`
        : 'The host name goes in the Windows folder name.';
}

function photoName(photo, index) {
    return `${String(index + 1).padStart(2, '0')}.${photo.extension}`;
}

function photoButton(label, name, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.setAttribute('aria-label', `${label} ${name}`);
    button.addEventListener('click', () => {
        action();
        clearPack();
        redrawPhotos();
    });
    return button;
}

function redrawPhotos() {
    byId('photoCount').textContent = photos.length ? `${photos.length} photos selected` : '';
    byId('photoList').replaceChildren(...photos.map((photo, index) => {
        const li = document.createElement('li');
        const label = document.createElement('div');
        label.className = 'photo-name';
        label.textContent = photoName(photo, index);
        const original = document.createElement('small');
        original.textContent = `${photo.file.name}${index === 0 ? ' · Cover' : ''}`;
        label.append(original);
        const buttons = document.createElement('div');
        buttons.className = 'photo-actions';
        if (index) buttons.append(photoButton('Make cover', photo.file.name, () => {
            photos.unshift(photos.splice(index, 1)[0]);
        }));
        buttons.append(photoButton('Remove', photo.file.name, () => {
            photos.splice(index, 1);
            URL.revokeObjectURL(photo.url);
        }));
        if (photo.url) {
            const image = document.createElement('img');
            image.className = 'photo-thumb';
            image.src = photo.url;
            image.alt = '';
            image.loading = 'lazy';
            image.addEventListener('error', () => image.remove(), { once: true });
            li.append(image);
        }
        li.append(label, buttons);
        return li;
    }));
}

function photoInfo(file) {
    const extension = file.name.split('.').at(-1).toLowerCase().replace(/^jpg$/, 'jpeg');
    if (!photoExtensions.has(extension) || file.size <= 0 || file.size > maxPhotoBytes) return null;
    const url = ['heic', 'heif'].includes(extension) ? '' : URL.createObjectURL(file);
    return { file, extension, url };
}

byId('photos').addEventListener('change', event => {
    const input = event.currentTarget;
    const selected = Array.from(input.files);
    input.value = '';
    if (!selected.length) return;
    clearPack();
    const incoming = selected.map(photoInfo).filter(Boolean);
    photos.push(...incoming);
    redrawPhotos();
    if (incoming.length !== selected.length) message('Some files were skipped. Choose image files of up to 50 MiB each.', true);
});

byId('generate').addEventListener('click', () => {
    if (![fields.title, fields.area, fields.notes].every(field => field.reportValidity())) return;
    const title = fields.title.value.trim();
    const area = fields.area.selectedOptions[0].text;
    const placeTitle = title.toLowerCase().includes(area.toLowerCase()) ? title : `${title} — ${area}`;
    const notes = fields.notes.value.trim();
    const lines = notes.includes('\n') ? notes.split(/\n+/) : notes.split(/[,;]\s+/);
    const features = lines.map(line => line.trim().replace(/^[-*•]\s*/, '')).filter(Boolean);
    fields.caption.value = [
        placeTitle, '', 'Amenities:',
        ...features.map(feature => '• ' + feature.charAt(0).toUpperCase() + feature.slice(1)),
        '', 'How to book:', 'Message PwaniStays with your dates and guest count to enquire.',
    ].join('\n');
    clearPack();
    fields.caption.focus();
});

form.addEventListener('input', () => {
    clearPack();
    updateFolderHint();
});

form.addEventListener('submit', async event => {
    event.preventDefault();
    clearPack();
    const host = folderPart(fields.host.value);
    const caption = fields.caption.value.trim();
    if (!window.zip) return message('The ZIP tool did not load. Refresh the page and try again.', true);
    if (!host || !caption) return message('Enter a host name and review your caption.', true);
    if (!photos.length) return message('Choose at least one photo.', true);
    if (photos.reduce((total, photo) => total + photo.file.size, 0) > maxPackBytes) {
        return message('This ZIP exceeds 2 GiB. Reduce the file sizes before preparing the property.', true);
    }

    const area = fields.area.value;
    const category = fields.category.value;
    const packId = crypto.randomUUID();
    const manifest = {
        version: 1, id: packId, area, category, host,
        photos: photos.map((photo, index) => photoName(photo, index)),
    };

    byId('packFields').disabled = true;
    try {
        const zipWriter = new window.zip.ZipWriter(new window.zip.BlobWriter('application/zip'), {
            useWebWorkers: false, level: 0,
        });
        await zipWriter.add('pwanistays-property.json', new window.zip.TextReader(JSON.stringify(manifest)));
        await zipWriter.add('caption.txt', new window.zip.TextReader(caption + '\n'));
        for (const [index, photo] of photos.entries()) {
            message(`Adding photo ${index + 1} of ${photos.length}…`);
            await zipWriter.add(manifest.photos[index], new window.zip.BlobReader(photo.file));
        }
        const content = await zipWriter.close();
        readyFile = new File([content], `pwanistays-${area}-${host}-${packId.slice(0, 8)}.zip`, { type: 'application/zip' });
        downloadUrl = URL.createObjectURL(readyFile);
        const download = byId('download');
        download.href = downloadUrl;
        download.download = readyFile.name;
        byId('share').hidden = !navigator.canShare?.({ files: [readyFile] });
        byId('delivery').hidden = false;
        message(`Ready. The ZIP contains ${photos.length} original photo(s) and caption.txt.`);
        download.focus();
    } catch {
        message('Could not prepare the ZIP. Try again with the page open.', true);
    } finally {
        byId('packFields').disabled = false;
    }
});

byId('share').addEventListener('click', async () => {
    try {
        await navigator.share({ files: [readyFile] });
    } catch (error) {
        if (error.name !== 'AbortError') message('Sharing is unavailable. Download the ZIP instead.', true);
    }
});
