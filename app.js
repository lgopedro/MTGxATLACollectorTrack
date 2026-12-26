// Configuration
const SPREADSHEET_ID = '1besJUzbnISGH7oHSEEKsVwdXiVlFSZJAGfr4JsorxJM';
const SHEET_NAME = 'Sheet1'; // Adjust if your sheet has a different name

// Only request the columns the page uses (prices and mana cost are left out)
const SHEET_QUERY = 'select A,B,C,D,E,K,L,M,N,O';

// Google Sheets public JSON export URL
const SHEETS_URL = `https://docs.google.com/spreadsheets/d/${SPREADSHEET_ID}/gviz/tq?tqx=out:json&tq=${encodeURIComponent(SHEET_QUERY)}`;

// Last sheet response, kept so repeat visits render without waiting for the network
const CACHE_KEY = 'mtgxatla-sheet-v1';

// Apps Script web app that writes to the sheet (see apps-script/Code.gs).
// This URL is public; changes also need the key, which is only kept on the user's device.
// While it is empty the page is read-only.
const EDIT_URL = 'https://script.google.com/macros/s/AKfycbzqtwMnsFt1kUHFzdGnkyLzwsgk_XXQHpjpumOdR0yZ2zKkqfsbMeyWBsFXn9FPLKsx8g/exec';
const EDIT_KEY_STORAGE = 'mtgxatla-edit-key';

const STATUS_LABELS = { owned: 'Obtenida', pending: 'En proceso', missing: 'Faltante' };

const PLACEHOLDER_IMAGE = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="488" height="680">' +
    '<rect width="100%" height="100%" fill="#d9d1c6"/>' +
    '<text x="50%" y="50%" text-anchor="middle" font-family="sans-serif" font-size="32" fill="#6b7078">Sin imagen</text></svg>'
);

// State
let allCards = [];
let filteredCards = [];
let viewMode = 'grid';
let modalCard = null;
let copyResetTimer = null;
let saving = false;
let saveCount = 0;          // Lets a slow initial load notice that a save made it outdated
let pendingChanges = null;  // Changes waiting for the user to enter the key

// Built card elements, reused when filtering or switching views
const elementCache = { grid: new Map(), list: new Map() };

// Column positions, in the order requested by SHEET_QUERY
const COLUMNS = {
    NUMBER: 0,      // Número
    NAME: 1,        // Nombre
    RARITY: 2,      // Rareza
    COLOR: 3,       // Color
    TYPE: 4,        // Tipo
    OWNED: 5,       // Tengo
    QUANTITY: 6,    // Cantidad
    FOIL: 7,        // Foil
    NOTES: 8,       // Notas
    IMAGE_URL: 9    // URL Imagen
};

// Initialize
document.addEventListener('DOMContentLoaded', () => {
    loadData();
    setupEventListeners();
});

// Setup event listeners
function setupEventListeners() {
    document.getElementById('filter-rarity').addEventListener('change', applyFilters);
    document.getElementById('filter-owned').addEventListener('change', applyFilters);
    document.getElementById('filter-color').addEventListener('change', applyFilters);
    document.getElementById('search-input').addEventListener('input', debounce(applyFilters, 300));
    document.getElementById('clear-filters').addEventListener('click', clearFilters);
    document.getElementById('view-grid').addEventListener('click', () => setViewMode('grid'));
    document.getElementById('view-list').addEventListener('click', () => setViewMode('list'));

    document.getElementById('modal-flip').addEventListener('click', flipModalCard);
    document.getElementById('modal-copy').addEventListener('click', copyModalName);

    setupEditListeners();

    // Close modal on outside click
    document.getElementById('card-modal').addEventListener('click', (e) => {
        if (e.target.id === 'card-modal') {
            closeModal();
        }
    });

    // Close modal on escape key
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeModal();
        }
    });
}

function setViewMode(mode) {
    viewMode = mode;
    const gridButton = document.getElementById('view-grid');
    const listButton = document.getElementById('view-list');
    gridButton.classList.toggle('active', mode === 'grid');
    listButton.classList.toggle('active', mode === 'list');
    gridButton.setAttribute('aria-pressed', mode === 'grid');
    listButton.setAttribute('aria-pressed', mode === 'list');
    renderBinder();
}

// Debounce function
function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// Load data from Google Sheets, showing the cached copy first when there is one
async function loadData() {
    hideError();

    const cached = readCache();
    const hasCachedCards = cached !== null && showCards(cached);
    showLoading(!hasCachedCards);

    try {
        const savesBefore = saveCount;
        const text = await fetchSheet();

        if (saveCount !== savesBefore) return; // The user saved meanwhile: this copy is outdated
        if (!hasCachedCards || text !== cached) {
            if (!showCards(text)) throw new Error('Unexpected response from Google Sheets');
            writeCache(text);
        }
        showLoading(false);
    } catch (error) {
        console.error('Error loading data:', error);
        if (hasCachedCards) return; // Keep showing the last known collection
        document.getElementById('loading').classList.add('hidden');
        showError();
    }
}

async function fetchSheet() {
    const response = await fetch(SHEETS_URL);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
}

// Parse a sheet response and render it. Returns false if it can't be parsed.
function showCards(text) {
    let cards;
    try {
        cards = parseCards(text);
    } catch (error) {
        return false;
    }

    allCards = cards;
    elementCache.grid.clear();
    elementCache.list.clear();
    updateStats();
    applyFilters();
    return true;
}

// Parse the JSONP response from Google Sheets into cards sorted by number
function parseCards(text) {
    const data = JSON.parse(text.substring(text.indexOf('{'), text.lastIndexOf('}') + 1));

    return data.table.rows.map((row, index) => {
        const cells = row.c;
        const status = parseStatus(getCellValue(cells[COLUMNS.OWNED]));
        return {
            id: index,
            number: getCellValue(cells[COLUMNS.NUMBER]),
            name: getCellValue(cells[COLUMNS.NAME]),
            rarity: getCellValue(cells[COLUMNS.RARITY]),
            color: getCellValue(cells[COLUMNS.COLOR]),
            type: getCellValue(cells[COLUMNS.TYPE]),
            status,
            owned: status === 'owned',
            quantity: parseInt(getCellValue(cells[COLUMNS.QUANTITY])) || 0,
            foil: parseFoil(getCellValue(cells[COLUMNS.FOIL])),
            notes: getCellValue(cells[COLUMNS.NOTES]),
            imageUrl: getCellValue(cells[COLUMNS.IMAGE_URL])
        };
    })
        .filter(card => card.name) // Filter out empty rows
        .sort((a, b) => (parseInt(a.number) || 0) - (parseInt(b.number) || 0));
}

// Storage can be unavailable (private mode, quota), so the cache is best effort
function readCache() {
    try {
        return localStorage.getItem(CACHE_KEY);
    } catch (error) {
        return null;
    }
}

function writeCache(text) {
    try {
        localStorage.setItem(CACHE_KEY, text);
    } catch (error) {
        // Ignore: the page works without the cache
    }
}

// Get cell value safely
function getCellValue(cell) {
    if (!cell) return '';
    return cell.v !== null && cell.v !== undefined ? String(cell.v) : '';
}

// Parse the "Tengo" field into 'owned' ("Si", "Sí", "Yes", "1", true, etc.),
// 'pending' ("En proceso": being bought) or 'missing'
function parseStatus(value) {
    const normalized = String(value).toLowerCase().trim();
    if (['si', 'sí', 'yes', '1', 'true', 'x'].includes(normalized)) return 'owned';
    if (normalized === 'en proceso') return 'pending';
    return 'missing';
}

// Parse foil field
function parseFoil(value) {
    if (!value) return false;
    const normalized = String(value).toLowerCase().trim();
    return ['si', 'sí', 'yes', '1', 'true', 'x', 'foil'].includes(normalized);
}

// Update all statistics
function updateStats() {
    updateTotalStats();
    updateRarityStats();
}

// Update total collection stats
function updateTotalStats() {
    const total = allCards.length;
    const owned = allCards.filter(card => card.owned).length;
    const percentage = total > 0 ? Math.round((owned / total) * 100) : 0;

    document.getElementById('owned-count').textContent = owned;
    document.getElementById('total-count').textContent = total;
    document.getElementById('total-percentage').textContent = percentage;

    const pending = allCards.filter(card => card.status === 'pending').length;
    const pendingCount = document.getElementById('pending-count');
    pendingCount.textContent = `${pending} en proceso`;
    pendingCount.classList.toggle('hidden', pending === 0);
}

// Update rarity statistics
function updateRarityStats() {
    const rarities = {
        'Common': { owned: 0, total: 0 },
        'Uncommon': { owned: 0, total: 0 },
        'Rare': { owned: 0, total: 0 },
        'Mythic': { owned: 0, total: 0 }
    };

    allCards.forEach(card => {
        const rarity = normalizeRarity(card.rarity);
        if (rarities[rarity]) {
            rarities[rarity].total++;
            if (card.owned) {
                rarities[rarity].owned++;
            }
        }
    });

    // Update Common
    updateRarityCard('common', rarities['Common']);

    // Update Uncommon
    updateRarityCard('uncommon', rarities['Uncommon']);

    // Update Rare
    updateRarityCard('rare', rarities['Rare']);

    // Update Mythic
    updateRarityCard('mythic', rarities['Mythic']);
}

// Normalize rarity names
function normalizeRarity(rarity) {
    if (!rarity) return 'Common';
    const normalized = rarity.toLowerCase().trim();

    if (normalized.includes('mythic') || normalized.includes('mítica')) return 'Mythic';
    if (normalized.includes('rare') || normalized.includes('rara')) return 'Rare';
    if (normalized.includes('uncommon') || normalized.includes('poco común') || normalized.includes('infrecuente')) return 'Uncommon';
    return 'Common';
}

// Update a rarity card
function updateRarityCard(rarityClass, stats) {
    document.getElementById(`${rarityClass}-owned`).textContent = stats.owned;
    document.getElementById(`${rarityClass}-total`).textContent = stats.total;
}

// Apply filters
function applyFilters() {
    const rarityFilter = document.getElementById('filter-rarity').value;
    const ownedFilter = document.getElementById('filter-owned').value;
    const colorFilter = document.getElementById('filter-color').value;
    const searchTerm = document.getElementById('search-input').value.toLowerCase().trim();

    filteredCards = allCards.filter(card => {
        // Rarity filter
        if (rarityFilter !== 'all' && normalizeRarity(card.rarity) !== rarityFilter) {
            return false;
        }

        // Owned filter
        if (ownedFilter !== 'all' && card.status !== ownedFilter) {
            return false;
        }

        // Color filter
        if (colorFilter !== 'all') {
            const cardColor = normalizeColor(card.color);
            if (cardColor !== colorFilter) {
                return false;
            }
        }

        // Search filter
        if (searchTerm && !matchesSearch(card, searchTerm)) {
            return false;
        }

        return true;
    });

    updateFilterNotice();
    renderBinder();
}

// Tell the user when filters are hiding cards, so gaps in the numbering make sense
function updateFilterNotice() {
    const search = document.getElementById('search-input').value.trim();
    let text = `Mostrando ${filteredCards.length} de ${allCards.length} cartas`;
    if (search) text += ` que coinciden con "${search}"`;

    document.getElementById('filter-notice-text').textContent = text;
    document.getElementById('filter-notice').classList.toggle('hidden', filteredCards.length === allCards.length);
}

function clearFilters() {
    ['filter-rarity', 'filter-owned', 'filter-color'].forEach(id => {
        document.getElementById(id).value = 'all';
    });
    document.getElementById('search-input').value = '';
    applyFilters();
}

// Match by name, or by card number ("297" or "#297")
function matchesSearch(card, searchTerm) {
    return card.name.toLowerCase().includes(searchTerm)
        || `#${card.number}`.startsWith(searchTerm.startsWith('#') ? searchTerm : `#${searchTerm}`);
}

// Normalize color
function normalizeColor(color) {
    if (!color) return 'Colorless';
    const normalized = color.toUpperCase().trim();

    // Must come first: "COLORLESS" contains an R and would be read as red
    if (normalized === 'COLORLESS' || normalized === 'INCOLORO') return 'Colorless';

    // Check for multicolor (contains multiple color letters or explicit multicolor)
    const colorLetters = ['W', 'U', 'B', 'R', 'G'];
    const foundColors = colorLetters.filter(c => normalized.includes(c));

    if (foundColors.length > 1) return 'Multicolor';
    if (foundColors.length === 1) return foundColors[0];

    if (normalized.includes('WHITE') || normalized.includes('BLANCO')) return 'W';
    if (normalized.includes('BLUE') || normalized.includes('AZUL')) return 'U';
    if (normalized.includes('BLACK') || normalized.includes('NEGRO')) return 'B';
    if (normalized.includes('RED') || normalized.includes('ROJO')) return 'R';
    if (normalized.includes('GREEN') || normalized.includes('VERDE')) return 'G';
    if (normalized.includes('MULTI')) return 'Multicolor';

    return 'Colorless';
}

// Render binder
function renderBinder() {
    const binderGrid = document.getElementById('binder-grid');
    binderGrid.classList.toggle('list-view', viewMode === 'list');
    binderGrid.replaceChildren(...filteredCards.map(getCardElement));
}

// Get the element for a card in the current view, building it only once
function getCardElement(card) {
    const cache = elementCache[viewMode];
    let element = cache.get(card.id);
    if (!element) {
        element = viewMode === 'list' ? createListRow(card) : createCardElement(card);
        cache.set(card.id, element);
    }
    return element;
}

// Create card element
function createCardElement(card) {
    const div = document.createElement('div');

    // Build class list
    let classes = ['card-slot'];
    classes.push(card.status);
    if (card.foil && card.owned) {
        classes.push('foil');
    }
    classes.push(`rarity-${normalizeRarity(card.rarity).toLowerCase()}`);
    div.className = classes.join(' ');
    div.onclick = () => openModal(card);

    // Card image
    const img = document.createElement('img');
    img.alt = card.name;
    img.loading = 'lazy'; // Must be set before src, or the image loads right away
    img.decoding = 'async';
    setCardImage(img, card.imageUrl);

    const backUrl = getBackImageUrl(card);
    if (backUrl) {
        const faces = document.createElement('div');
        faces.className = 'slot-faces';
        faces.appendChild(img);
        div.appendChild(faces);
        div.appendChild(createSlotFlipButton(card, faces, backUrl));
    } else {
        div.appendChild(img);
    }

    // Foil overlay (for holographic effect)
    if (card.foil && card.owned) {
        const foilOverlay = document.createElement('div');
        foilOverlay.className = 'foil-overlay';
        div.appendChild(foilOverlay);
    }

    // Card number badge
    if (card.number) {
        const numberBadge = document.createElement('span');
        numberBadge.className = 'card-number';
        numberBadge.textContent = `#${card.number}`;
        div.appendChild(numberBadge);
    }

    if (card.status === 'pending') {
        const pendingBadge = document.createElement('span');
        pendingBadge.className = 'pending-badge';
        pendingBadge.textContent = STATUS_LABELS.pending;
        div.appendChild(pendingBadge);
    }

    // Rarity indicator
    const rarityIndicator = document.createElement('span');
    rarityIndicator.className = `card-rarity-indicator ${normalizeRarity(card.rarity).toLowerCase()}`;
    rarityIndicator.textContent = getRarityLetter(card.rarity);
    div.appendChild(rarityIndicator);

    return div;
}

// Small button that flips a double-faced card in place, without opening the detail
function createSlotFlipButton(card, faces, backUrl) {
    const [frontName, backName] = card.name.split(' // ');
    let back = null;
    let flipped = false;

    // The back is only downloaded once the user is about to flip the card
    const loadBack = () => {
        if (back) return;
        back = document.createElement('img');
        back.className = 'slot-back';
        back.alt = backName;
        setCardImage(back, backUrl);
        faces.appendChild(back);
    };

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'slot-flip';
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 11a8 8 0 0 0-14.3-4L4 9m0-5v5h5M4 13a8 8 0 0 0 14.3 4L20 15m0 5v-5h-5"/></svg>';

    const updateLabel = () => {
        const label = `Voltear: ver ${flipped ? frontName : backName}`;
        button.setAttribute('aria-label', label);
        button.title = label;
    };
    updateLabel();

    button.addEventListener('pointerenter', loadBack);
    button.addEventListener('focus', loadBack);
    button.addEventListener('click', async (e) => {
        e.stopPropagation(); // Don't open the detail
        loadBack();
        flipped = !flipped;
        updateLabel();
        await back.decode().catch(() => {}); // Avoid turning to a blank face
        faces.classList.toggle('flipped', flipped);
    });

    return button;
}

function createListRow(card) {
    const row = document.createElement('div');
    row.className = `card-row rarity-${normalizeRarity(card.rarity).toLowerCase()}`;
    row.onclick = () => openModal(card);

    const number = document.createElement('span');
    number.className = 'row-number';
    number.textContent = card.number ? `#${card.number}` : '-';
    row.appendChild(number);

    const name = document.createElement('span');
    name.className = 'row-name';
    name.textContent = card.name;
    row.appendChild(name);

    const rarity = document.createElement('span');
    rarity.className = `row-rarity ${normalizeRarity(card.rarity).toLowerCase()}`;
    rarity.textContent = normalizeRarity(card.rarity);
    row.appendChild(rarity);

    const status = document.createElement('span');
    status.className = `row-owned ${card.status}`;
    status.textContent = STATUS_LABELS[card.status];
    row.appendChild(status);

    return row;
}

// Set an image source, falling back to the placeholder if it is missing or fails
function setCardImage(img, url) {
    img.onerror = () => {
        img.onerror = null;
        img.src = PLACEHOLDER_IMAGE;
    };
    img.src = url || PLACEHOLDER_IMAGE;
}

// Higher-res version of a Scryfall image, used in the card detail
function getLargeImageUrl(url) {
    return url.replace(/\/(small|normal)\//, '/large/');
}

// Back face image for double-faced cards ("Front // Back"), or '' if there is none.
// Scryfall serves both faces under the same path, changing only front/back.
function getBackImageUrl(card) {
    if (!card.name.includes(' // ') || !card.imageUrl.includes('/front/')) return '';
    return card.imageUrl.replace('/front/', '/back/');
}

// Get rarity letter
function getRarityLetter(rarity) {
    const normalized = normalizeRarity(rarity);
    return normalized.charAt(0);
}

// Open modal
function openModal(card) {
    const modal = document.getElementById('card-modal');

    modalCard = card;
    showModalImages(card);
    showCopyStatus('');

    document.getElementById('modal-name').textContent = card.name;
    document.getElementById('modal-type').textContent = card.type;

    const rarityBadge = document.getElementById('modal-rarity');
    rarityBadge.textContent = card.rarity;
    rarityBadge.className = `rarity-badge ${normalizeRarity(card.rarity).toLowerCase()}`;

    showModalStatus(card);
    showEditPanel('actions');

    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
}

function showModalStatus(card) {
    const ownedStatus = document.getElementById('modal-owned-status');
    ownedStatus.textContent = {
        owned: '✓ En tu colección',
        pending: '⏳ En proceso de compra',
        missing: '✗ No la tienes'
    }[card.status];
    ownedStatus.className = card.status;

    document.getElementById('modal-quantity').textContent = card.owned ? `Cantidad: ${card.quantity}` : '';
    document.getElementById('modal-foil').textContent = card.owned && card.foil ? '✨ Versión Foil' : '';
    document.getElementById('modal-notes').textContent = card.notes ? `Notas: ${card.notes}` : '';
}

// Editing: change a card's status from its detail

function setupEditListeners() {
    document.getElementById('mark-pending').addEventListener('click', () => saveCard({ status: 'pending' }));
    document.getElementById('mark-missing').addEventListener('click', () => saveCard({ status: 'missing' }));
    document.getElementById('mark-owned').addEventListener('click', openOwnedForm);
    document.getElementById('owned-cancel').addEventListener('click', () => showEditPanel('actions'));
    document.getElementById('key-cancel').addEventListener('click', () => {
        // Go back to the form if there is one half done, so nothing typed is lost
        showEditPanel(pendingChanges.status === 'owned' ? 'owned-form' : 'actions');
    });
    document.getElementById('owned-remove').addEventListener('click', () => {
        if (confirm('¿Marcar esta carta como faltante? Se borran la cantidad y el foil.')) {
            saveCard({ status: 'missing' });
        }
    });

    document.getElementById('owned-form').addEventListener('submit', (e) => {
        e.preventDefault();
        saveCard({
            status: 'owned',
            quantity: Number(document.getElementById('owned-quantity').value),
            foil: document.getElementById('owned-foil').checked,
            notes: document.getElementById('owned-notes').value.trim()
        });
    });

    document.getElementById('key-form').addEventListener('submit', (e) => {
        e.preventDefault();
        saveCard(pendingChanges, document.getElementById('edit-key').value.trim());
    });
}

// Show one of the edit panels: 'actions', 'owned-form' or 'key-form'
function showEditPanel(panel) {
    document.getElementById('modal-edit').classList.toggle('hidden', !EDIT_URL);
    ['actions', 'owned-form', 'key-form'].forEach(id => {
        document.getElementById(id).classList.toggle('hidden', id !== panel);
    });
    showEditMessage('');

    if (panel === 'actions') {
        document.getElementById('mark-pending').classList.toggle('hidden', modalCard.status !== 'missing');
        document.getElementById('mark-missing').classList.toggle('hidden', modalCard.status !== 'pending');
        document.getElementById('mark-owned').textContent = modalCard.owned ? 'Editar' : 'Ya la tengo';
    }
}

function openOwnedForm() {
    document.getElementById('owned-quantity').value = Math.max(modalCard.quantity, 1);
    document.getElementById('owned-foil').checked = modalCard.owned && modalCard.foil;
    document.getElementById('owned-notes').value = modalCard.notes;
    document.getElementById('owned-remove').classList.toggle('hidden', !modalCard.owned);
    showEditPanel('owned-form');
}

function askForKey(changes, message) {
    pendingChanges = changes;
    showEditPanel('key-form');
    showEditMessage(message);
    const input = document.getElementById('edit-key');
    input.value = '';
    input.focus();
}

function showEditMessage(text) {
    document.getElementById('edit-message').textContent = text;
}

function setSaving(value) {
    saving = value;
    document.querySelectorAll('#modal-edit button, #modal-edit input, #modal-edit textarea').forEach(control => {
        control.disabled = value;
    });
    if (value) showEditMessage('Guardando…');
}

// Save changes to the open card in the sheet, and update the page once they are stored
async function saveCard(changes, key = readEditKey()) {
    if (saving) return;
    if (!key) {
        askForKey(changes, '');
        return;
    }

    const card = modalCard;
    let result;
    setSaving(true);
    try {
        // A plain string body avoids a CORS preflight, which Apps Script can't answer
        const response = await fetch(EDIT_URL, {
            method: 'POST',
            body: JSON.stringify({ key, number: card.number, name: card.name, ...changes }),
            signal: AbortSignal.timeout(30000)
        });
        result = await response.json();
    } catch (error) {
        console.error('Error saving card:', error);
        result = { ok: false, error: 'no_response' };
    }
    setSaving(false);

    if (result.ok) {
        writeEditKey(key);
        applySavedChanges(card, changes);
    } else if (result.error === 'bad_key') {
        writeEditKey('');
        askForKey(changes, 'La clave no es correcta.');
    } else {
        showEditMessage({
            no_response: 'No hubo respuesta. Revisa tu conexión y recarga la página para ver si se guardó.',
            card_not_found: 'No encontré esta carta en tu hoja. Recarga la página e inténtalo de nuevo.',
            key_not_configured: 'Falta escribir tu clave en el script de Google.'
        }[result.error] || 'No se pudo guardar. Inténtalo de nuevo.');
    }
}

function applySavedChanges(savedCard, changes) {
    saveCount++;
    // The collection may have been reloaded since the card was opened
    const card = allCards.find(c => c.number === savedCard.number && c.name === savedCard.name) || savedCard;
    card.status = changes.status;
    card.owned = changes.status === 'owned';
    card.quantity = card.owned ? changes.quantity : 0;
    card.foil = card.owned && changes.foil;
    if (changes.notes !== undefined) card.notes = changes.notes;

    elementCache.grid.delete(card.id);
    elementCache.list.delete(card.id);
    updateStats();
    applyFilters();

    modalCard = card;
    showModalStatus(card);
    showEditPanel('actions');
    showEditMessage('Guardado ✓');

    // Refresh the stored copy, so the next visit doesn't start with the old status
    fetchSheet().then(text => {
        parseCards(text); // Throws if the response is not a valid sheet
        writeCache(text);
    }).catch(error => console.error('Error refreshing cache:', error));
}

function readEditKey() {
    try {
        return localStorage.getItem(EDIT_KEY_STORAGE) || '';
    } catch (error) {
        return '';
    }
}

function writeEditKey(key) {
    try {
        if (key) localStorage.setItem(EDIT_KEY_STORAGE, key);
        else localStorage.removeItem(EDIT_KEY_STORAGE);
    } catch (error) {
        // Ignore: the key will be asked for again
    }
}

// Load the card faces and enable flipping when there is a back
function showModalImages(card) {
    const flip = document.getElementById('modal-flip');
    const front = document.getElementById('modal-image');
    const back = document.getElementById('modal-image-back');
    const [frontName, backName] = card.name.split(' // ');
    const backUrl = getBackImageUrl(card);

    setFlipped(false);
    flip.disabled = !backUrl;
    front.alt = frontName;
    setCardImage(front, card.imageUrl);
    upgradeModalImage(front, card, card.imageUrl);

    if (backUrl) {
        back.alt = backName;
        setCardImage(back, backUrl);
        upgradeModalImage(back, card, backUrl);
    } else {
        back.alt = '';
        back.removeAttribute('src');
    }
}

// Swap in the high-res image once downloaded, if the card is still open
function upgradeModalImage(img, card, url) {
    if (!url) return;
    const large = new Image();
    large.onload = () => {
        if (modalCard === card) img.src = large.src;
    };
    large.src = getLargeImageUrl(url);
}

function flipModalCard() {
    setFlipped(!document.getElementById('modal-flip').classList.contains('flipped'));
}

function setFlipped(flipped) {
    const flip = document.getElementById('modal-flip');
    flip.classList.toggle('flipped', flipped);
    flip.setAttribute('aria-pressed', flipped);
    document.getElementById('modal-image').setAttribute('aria-hidden', flipped);
    document.getElementById('modal-image-back').setAttribute('aria-hidden', !flipped);
    document.getElementById('modal-flip-label').textContent = flipped ? 'Ver frente' : 'Ver reverso';
}

// Copy the open card's name to the clipboard
async function copyModalName() {
    const card = modalCard;
    let status = 'Copiado';
    try {
        await navigator.clipboard.writeText(card.name);
    } catch (error) {
        console.error('Error copying name:', error);
        status = 'No se pudo copiar';
    }
    if (modalCard !== card) return; // Closed or changed meanwhile

    showCopyStatus(status);
    copyResetTimer = setTimeout(() => showCopyStatus(''), 2000);
}

function showCopyStatus(status) {
    clearTimeout(copyResetTimer);
    document.getElementById('modal-copy').classList.toggle('copied', status === 'Copiado');
    document.getElementById('modal-copy-status').textContent = status;
}

// Close modal
function closeModal() {
    if (saving) return; // Stay open so the result is seen
    modalCard = null;
    document.getElementById('card-modal').classList.add('hidden');
    document.body.style.overflow = '';
}

// Show/hide loading
function showLoading(show) {
    const loading = document.getElementById('loading');
    const summary = document.getElementById('summary');
    const filters = document.getElementById('filters');
    const binder = document.getElementById('binder');

    if (show) {
        loading.classList.remove('hidden');
        summary.classList.add('hidden');
        filters.classList.add('hidden');
        binder.classList.add('hidden');
    } else {
        loading.classList.add('hidden');
        summary.classList.remove('hidden');
        filters.classList.remove('hidden');
        binder.classList.remove('hidden');
    }
}

// Show error
function showError() {
    document.getElementById('error').classList.remove('hidden');
}

// Hide error
function hideError() {
    document.getElementById('error').classList.add('hidden');
}
