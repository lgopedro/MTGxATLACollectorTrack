/**
 * Guarda en la hoja de Google los cambios hechos desde la página.
 *
 * Este archivo es público: la clave real se escribe solo en tu copia de
 * https://script.google.com, nunca aquí.
 *
 * Si cambias algo después de publicarlo (también la clave), ve a
 * Implementar > Gestionar implementaciones > Editar > Versión: Nueva versión.
 */
const CLAVE = 'ESCRIBE-AQUI-TU-CLAVE'; // Mínimo 10 caracteres

const SPREADSHEET_ID = '1besJUzbnISGH7oHSEEKsVwdXiVlFSZJAGfr4JsorxJM';
const SHEET_NAME = 'Avatar_TLA_Collection_Tracker';
const STATUS_VALUES = { owned: 'Si', pending: 'En proceso', missing: '' };
const MAX_NOTES_LENGTH = 500;

// Opening the web app URL in a browser shows whether it is ready
function doGet() {
  return reply({ ok: isKeyConfigured(), service: 'coleccion-avatar' });
}

function doPost(e) {
  try {
    const request = JSON.parse(e.postData.contents);

    if (!isKeyConfigured()) return reply({ ok: false, error: 'key_not_configured' });
    if (request.key !== CLAVE) {
      Utilities.sleep(1500); // Slow down guessing
      return reply({ ok: false, error: 'bad_key' });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      return reply(saveCard(request));
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    console.error(error);
    return reply({ ok: false, error: 'failed' });
  }
}

function isKeyConfigured() {
  return CLAVE !== 'ESCRIBE-AQUI-TU-CLAVE' && CLAVE.length >= 10;
}

function saveCard(request) {
  if (!Object.prototype.hasOwnProperty.call(STATUS_VALUES, request.status)) {
    return { ok: false, error: 'bad_request' };
  }
  const owned = request.status === 'owned';
  const quantity = Number(request.quantity);
  if (owned && !(Number.isInteger(quantity) && quantity >= 1 && quantity <= 999)) {
    return { ok: false, error: 'bad_request' };
  }

  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(SHEET_NAME);
  const values = sheet.getDataRange().getValues();
  const column = {};
  ['Número', 'Nombre', 'Tengo', 'Cantidad', 'Foil', 'Notas'].forEach(title => {
    const index = values[0].indexOf(title);
    if (index === -1) throw new Error('Falta la columna ' + title);
    column[title] = index;
  });

  // Match the name too, so a changed sheet can never update the wrong card
  const index = values.findIndex((row, i) => i > 0
    && String(row[column['Número']]) === String(request.number)
    && String(row[column['Nombre']]) === String(request.name));
  if (index === -1) return { ok: false, error: 'card_not_found' };

  const row = index + 1;
  const cell = title => sheet.getRange(row, column[title] + 1);

  cell('Tengo').setValue(STATUS_VALUES[request.status]);
  if (owned) {
    cell('Cantidad').setValue(quantity);
    cell('Foil').setValue(request.foil === true ? 'Si' : 'No');
  } else {
    // Same behavior the sheet had: the quantity becomes 1 if "Si" is typed by hand
    cell('Cantidad').setFormula('=IF(' + cell('Tengo').getA1Notation() + '="Si";1;0)');
    cell('Foil').setValue('');
  }
  if (typeof request.notes === 'string') {
    // Rich text is always stored as text, never read as a formula, number or date
    const notes = request.notes.trim().slice(0, MAX_NOTES_LENGTH);
    if (notes) cell('Notas').setRichTextValue(SpreadsheetApp.newRichTextValue().setText(notes).build());
    else cell('Notas').clearContent();
  }
  SpreadsheetApp.flush();

  return { ok: true };
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
