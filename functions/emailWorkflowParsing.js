const { createHash, createPublicKey, verify } = require('node:crypto');
const Busboy = require('@fastify/busboy');

const MAX_PDF_BYTES = 3 * 1024 * 1024;
const MAX_MAIL_BYTES = 10 * 1024 * 1024;
const clean = (value, limit = 250) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const normalizeName = (value) => clean(value).normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const estimateKey = (value) => clean(value, 61).replace(/^#\s*/, '').toUpperCase();
const validEstimateNumber = (value) => /^[A-Z0-9][A-Z0-9._/-]{0,59}$/.test(value);
const alphaInvoiceNumber = (value) => clean(value, 61).toUpperCase();
const validInvoiceNumber = (value) => /^INV[0-9]+$/.test(value);
const CREDIT_DOCUMENT = /\b(?:credit\s+(?:memo|note)(?=\s*(?:#|:|no\.?\s|[A-Z]*\d|$))|return\s+authorization(?=\s*(?:#|:|no\.?\s|RMA|\d|$)))/im;
const SIGNED_MONEY = /(?:\(\s*\$?\s*[\d,]+\.\d{2}\s*\)|[−-]?\s*\$?\s*[−-]?\s*[\d,]+\.\d{2})/;

function decodeEntities(value) {
  const names = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original, name) => {
    if (!name.startsWith('#')) return names[name.toLowerCase()] ?? original;
    const hex = name[1].toLowerCase() === 'x';
    const number = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number) : original;
  });
}

function htmlToText(value) {
  return decodeEntities(clean(value, 400_000)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<\/(td|th)\s*>/gi, '\t')
    .replace(/<br\s*\/?>|<\/(p|tr|div|h[1-6]|li)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, ''))
    .replace(/\\n/g, ' ')
    .split('\n').map((line) => line.replace(/[ \r\u00a0]+/g, ' ').trim()).filter(Boolean).join('\n');
}

function emailAddress(value) {
  const input = clean(value, 500);
  const address = input.match(/<([^<>]+)>\s*$/)?.[1] || input;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address) ? address.toLowerCase() : '';
}

function senderAuthenticated(value, domain) {
  return [...clean(value, 2000).matchAll(/\{\s*@([a-z0-9.-]+)\s*:\s*pass\s*\}/gi)]
    .some(([, signer]) => signer.toLowerCase() === domain || signer.toLowerCase().endsWith('.' + domain));
}

function dateString(value) {
  const text = clean(value);
  const slashed = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const date = slashed ? [slashed[3], slashed[1].padStart(2, '0'), slashed[2].padStart(2, '0')].join('-') : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const timestamp = Date.parse(date + 'T12:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date ? date : '';
}

function cents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const amount = String(value).trim().replace(/^\((.*)\)$/, '-$1').replaceAll('−', '-').replace(/[$,\s]/g, '');
  if (!/^-?\d{1,9}(?:\.\d{1,2})?$/.test(amount)) return null;
  return Math.round(Number(amount) * 100);
}

function gmailVerification({ from, subject, body, html, dkim }) {
  if (!['forwarding-noreply@google.com', 'gmail-noreply@google.com'].includes(from)
    || !(senderAuthenticated(dkim, 'google.com') || senderAuthenticated(dkim, 'gmail.com'))
    || !/forwarding (?:confirmation|verification)/i.test(subject)) return null;
  const combined = decodeEntities(html + '\n' + body);
  const link = combined.match(/https:\/\/mail\.google\.com\/mail\/vf-[a-z0-9_/?=&.%-]+/i)?.[0] || '';
  const code = combined.match(/(?:confirmation|verification) code\s*:?\s*(\d{6,12})/i)?.[1] || '';
  return link || code ? { link, code } : null;
}

function quickBooksApproval({ from, subject, body, dkim }) {
  if (from !== 'quickbooks@notification.intuit.com' || !senderAuthenticated(dkim, 'intuit.com')) return null;
  const subjectNumber = subject.match(/^Estimate\s*#\s*([^\s]+)\s+approved[.!]?$/i)?.[1];
  const bodyNumber = body.match(/\bEstimate no\.?\s*#?\s*([^\s]+)/i)?.[1];
  const number = estimateKey(subjectNumber);
  const approvedOn = dateString(body.match(/\bApproved on\s+(\d{1,2}\/\d{1,2}\/\d{4})\b/i)?.[1]);
  if (!validEstimateNumber(number) || number !== estimateKey(bodyNumber) || !approvedOn || !/Estimate approved!/i.test(body)) return null;
  return { number, approvedOn, totalCents: cents(body.match(/\bEstimate total\s+\$([\d,.]+)/i)?.[1]) };
}

function tableRows(html, { dataOnly = false } = {}) {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)]
    .filter((row) => !dataOnly || /<td\b/i.test(row[1]))
    .map((row) => [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]\s*>/gi)]
      .map((cell) => htmlToText(cell[1]).replace(/\s+/g, ' ').trim()))
    .filter((row) => row.length);
}

function plainCreditRows(body) {
  const text = body.replace(/\t+/g, '\n').split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  const detail = (text.split(/^Quantity\nItem\nOptions\nRate\nAmount\n/im)[1] || '').split(/\nTotal\n/i, 1)[0];
  const pattern = new RegExp(`^(\\d+(?:\\.\\d+)?)\\n([a-z\\d._/-]+)\\n([^\\n]+)\\n(${SIGNED_MONEY.source})\\n(${SIGNED_MONEY.source})(?=\\n|$)`, 'gim');
  return [...detail.matchAll(pattern)].map(([, quantity, sku, name, price, amount]) => ['1', sku, name, quantity, 'ea', '', price, amount]);
}

function alphaReceipt({ html, body, subject }) {
  const invoiceHeader = html.match(/<macro\b[^>]*\bid\s*=\s*["']nlheader["'][^>]*>[\s\S]*?<\/macro\s*>/i)?.[0];
  const compact = (htmlToText(invoiceHeader) + ' ' + body).replace(/\s+/g, ' ');
  const creditDocument = CREDIT_DOCUMENT.test(subject) || CREDIT_DOCUMENT.test(htmlToText(invoiceHeader)) || CREDIT_DOCUMENT.test(body);
  const creditNumber = (subject + '\n' + htmlToText(invoiceHeader) + '\n' + body)
    .match(/\b(?:Credit\s+(?:Memo|Note)|Return\s+Authorization)\s*(?:#\s*|No\.?\s*)?:?\s*([A-Z]*[- ]?\d+[A-Z0-9-]*)\b/i)?.[1];
  const invoiceNumbers = /\bInvoice\s*#\s*:?\s*(INV\d+)\b/i;
  const documentNumber = alphaInvoiceNumber(compact.match(invoiceNumbers)?.[1]);
  const subjectNumber = alphaInvoiceNumber(subject.match(invoiceNumbers)?.[1]);
  const number = alphaInvoiceNumber((creditDocument && creditNumber) || documentNumber || subjectNumber);
  const rows = tableRows(html);
  const poHeader = rows.findIndex((row) => row.some((cell) => /^PO\s*#$/i.test(cell)));
  const poColumn = poHeader < 0 ? -1 : rows[poHeader].findIndex((cell) => /^PO\s*#$/i.test(cell));
  const poRow = rows[poHeader + 1] || [];
  const poValue = poColumn >= 0 && poRow.length === rows[poHeader].length ? clean(poRow[poColumn], 100)
    : creditDocument ? clean(body.match(/^PO #\nShipping Method\n([^\n]+)/im)?.[1], 100) : '';
  const table = html.match(/<table\b[^>]*\bclass\s*=\s*["']?itemtable\b[^>]*>[\s\S]*?<\/table\s*>/i)?.[0] || '';
  const creditItems = creditDocument && /<th\b[^>]*>\s*Quantity\s*<\/th>/i.test(table);
  const rowsToParse = creditItems ? [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)].map(row => {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td\s*>/gi)].map(cell => htmlToText(cell[1]));
    if (cells.length !== 5) return [];
    const [quantity, item, , rate, amount] = cells;
    const [sku, ...description] = item.split('\n');
    return ['1', sku, description.join(' ') || sku, quantity, 'ea', '', rate, amount];
  }) : creditDocument && !table ? plainCreditRows(body) : tableRows(table);
  const items = rowsToParse.filter((row) => row.length >= 8 && /^\d+$/.test(row[0]));
  const uncertainLineItems = !creditDocument && tableRows(table, { dataOnly: true }).some((row) =>
    row.some(Boolean) && (row.length < 8 || !/^\d+$/.test(row[0]) || !row[1] || !row[2]
      || row.slice(6).filter((cell) => cents(cell) !== null).length !== 2 || !/^(yes|no)$/i.test(row.at(-1))));
  const money = (label) => cents(body.match(new RegExp('(?:^|\\n)' + label + '[ \\t\\r\\n]+(' + SIGNED_MONEY.source + ')', 'i'))?.[1]
    || compact.match(new RegExp('(?:^|\\s)' + label + '\\s+(' + SIGNED_MONEY.source + ')', 'i'))?.[1]);
  const lines = items.slice(0, 120).map(([, sku, name, quantity, uom, lotSerial, ...amounts]) => {
    const prices = amounts.filter((cell) => cents(cell) !== null);
    return {
      sku: clean(sku, 100), name: clean(name, 240), quantity: clean(quantity, 30).replaceAll(',', '').replaceAll('−', '-'),
      uom: clean(uom, 20) || 'ea', lotSerial: clean(lotSerial, 90), priceCents: cents(prices.at(-2)),
      amountCents: cents(prices.at(-1)), taxable: /^yes$/i.test(amounts.at(-1) || ''),
    };
  });
  const signed = amount => creditDocument && amount !== null && amount > 0 ? -amount : amount;
  const deriveTotals = creditDocument && (creditItems || !table) && lines.length > 0;
  const subtotal = money('Subtotal') ?? (deriveTotals ? lines.reduce((sum, line) => sum + (line.amountCents || 0), 0) : null);
  const total = signed(money('(?<!Tax )Total'));
  const tax = signed(money('Tax(?: Total)?')) ?? (deriveTotals && total !== null && subtotal !== null ? total - signed(subtotal) : null);
  return {
    number,
    date: dateString(compact.match(/Date:\s*(\d{1,2}\/\d{1,2}\/\d{4})\b/i)?.[1]
      || (creditDocument && (htmlToText(invoiceHeader) || body).match(/\b(\d{1,2}\/\d{1,2}\/\d{4})\b/)?.[1])),
    poValue,
    creditDocument,
    invoiceNumberMismatch: !creditDocument && Boolean(documentNumber && subjectNumber && documentNumber !== subjectNumber),
    uncertainLineItems,
    subtotalCents: signed(subtotal), taxCents: tax, totalCents: total,
    lines: creditDocument ? lines.map(line => ({ ...line, quantity: line.quantity.replace(/^(-)?(?=\d)/, '-'),
      priceCents: line.priceCents === null ? null : Math.abs(line.priceCents), amountCents: signed(line.amountCents) })) : lines,
    truncated: items.length > 120,
  };
}

function alphaNeedsCreditReview(draft) {
  return draft.creditDocument === true || [draft.subtotalCents, draft.taxCents, draft.totalCents].some((value) => value < 0)
    || draft.lines.some((line) => Number(line.quantity) < 0 || line.priceCents < 0 || line.amountCents < 0);
}

function validSignature(body, timestamp, signature, publicKey, now = Date.now()) {
  if (!Buffer.isBuffer(body) || body.length > MAX_MAIL_BYTES || !/^\d{10}$/.test(timestamp || '')
    || Math.abs(now / 1000 - Number(timestamp)) > 10 * 60 || !signature || !publicKey) return false;
  try {
    const key = publicKey.includes('BEGIN PUBLIC KEY') ? publicKey.replaceAll('\\n', '\n')
      : createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
    return verify('sha256', Buffer.concat([Buffer.from(timestamp), body]), key, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

function readMultipart(body, contentType) {
  return new Promise((resolve, reject) => {
    const fields = Object.create(null);
    const attachments = [];
    const parser = new Busboy({
      headers: { 'content-type': contentType },
      limits: { fields: 35, files: 25, fieldSize: 500_000, fileSize: MAX_PDF_BYTES, parts: 60 },
    });
    parser.on('field', (field, value, nameTruncated, valueTruncated) => {
      if (!nameTruncated && (!valueTruncated || field === 'html' || field === 'text')) fields[field] = value;
    });
    parser.on('file', (field, file, name, encoding, type) => {
      const pdf = /^attachment\d+$/.test(field) && (type === 'application/pdf' || /\.pdf$/i.test(name || ''));
      if (!pdf || attachments.length >= 2) {
        file.resume();
        return;
      }
      const data = [];
      file.on('data', (chunk) => data.push(chunk));
      file.on('error', reject);
      file.on('end', () => {
        const buffer = Buffer.concat(data);
        if (!file.truncated && attachments.length < 2 && buffer.subarray(0, 5).toString() === '%PDF-') {
          attachments.push({ name: clean(name, 150) || 'invoice.pdf', buffer });
        }
      });
    });
    parser.on('error', reject);
    parser.on('finish', () => resolve({ fields, attachments }));
    parser.end(body);
  });
}

function readMail(fields) {
  let recipient = '';
  try {
    const addresses = JSON.parse(fields.envelope).to;
    if (Array.isArray(addresses) && addresses.length === 1) recipient = emailAddress(addresses[0]);
  } catch {
    // A delivery without an SMTP recipient cannot be assigned to a company.
  }
  const html = clean(fields.html, 400_000);
  const body = (htmlToText(html) || clean(fields.text, 140_000)).slice(0, 140_000);
  const headerId = clean(fields.headers, 140_000).match(/^Message-ID:\s*<?([^<>\r\n]+)>?/im)?.[1];
  return {
    recipient, html, body, from: emailAddress(fields.from), subject: clean(fields.subject, 500),
    dkim: fields.dkim, messageId: clean(headerId, 400),
  };
}

module.exports = {
  alphaInvoiceNumber, alphaNeedsCreditReview, alphaReceipt, cents, clean, CREDIT_DOCUMENT, dateString, emailAddress, estimateKey, gmailVerification, hash,
  MAX_MAIL_BYTES, MAX_PDF_BYTES, normalizeName, quickBooksApproval, readMail, readMultipart, senderAuthenticated,
  validEstimateNumber, validInvoiceNumber, validSignature,
};
