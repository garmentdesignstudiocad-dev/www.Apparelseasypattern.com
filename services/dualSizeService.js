'use strict';

/**
 * Dual Sizing System for Apparel Easy Patterns
 * Implements owner-approved dual sizing (XS–7XL) with exact numeric DXF mappings.
 */

const SHIRT_DUAL_SIZES = [
  { alpha: 'XS', numeric: '38', display: 'XS (38)', canonical: 'XS', aliases: ['38'] },
  { alpha: 'S', numeric: '39', display: 'S (39)', canonical: 'S', aliases: ['39'] },
  { alpha: 'M', numeric: '40', display: 'M (40)', canonical: 'M', aliases: ['40'] },
  { alpha: 'L', numeric: '42', display: 'L (42)', canonical: 'L', aliases: ['42'] },
  { alpha: 'XL', numeric: '44', display: 'XL (44)', canonical: 'XL', aliases: ['44'] },
  { alpha: '2XL', numeric: '46', display: '2XL (46)', canonical: '2XL', aliases: ['XXL', '2XL / XXL', '2XL/XXL', '46'] },
  { alpha: '3XL', numeric: '48', display: '3XL (48)', canonical: '3XL', aliases: ['48'] },
  { alpha: '4XL', numeric: '50', display: '4XL (50)', canonical: '4XL', aliases: ['50'] },
  { alpha: '5XL', numeric: '52', display: '5XL (52)', canonical: '5XL', aliases: ['52'] },
  { alpha: '6XL', numeric: '54', display: '6XL (54)', canonical: '6XL', aliases: ['54'] },
  { alpha: '7XL', numeric: '56', display: '7XL (56)', canonical: '7XL', aliases: ['56'] }
];

const ALL_SHIRT_CANONICAL_SIZES = SHIRT_DUAL_SIZES.map(s => s.canonical);

function isShirt(product) {
  if (!product) return false;
  const type = String(product.product_type || '').toLowerCase();
  if (type) return type === 'shirt';
  const cat = String(product.category || '').toLowerCase();
  const name = String(product.name || product.product_name || '').toLowerCase();
  const slug = String(product.slug || '').toLowerCase();
  return type === 'shirt' || /^(?:mens-|womens-)?shirts?$/.test(cat) || /\bshirt\b/.test(name) || /(?:^|-)shirt(?:-|$)/.test(slug) || product.dual_sizing_enabled === true;
}

function normalizeInput(val) {
  return String(val || '').trim();
}

function findShirtEntry(rawSize) {
  const clean = normalizeInput(rawSize).toLowerCase();
  if (!clean) return null;
  return SHIRT_DUAL_SIZES.find(entry => {
    if (entry.alpha.toLowerCase() === clean) return true;
    if (entry.numeric.toLowerCase() === clean) return true;
    if (entry.display.toLowerCase() === clean) return true;
    if (entry.aliases.some(a => a.toLowerCase() === clean)) return true;
    // Handle display format with optional spaces e.g. "XS(38)" or "XS (38)"
    if (`${entry.alpha}(${entry.numeric})`.toLowerCase() === clean.replace(/\s+/g, '')) return true;
    return false;
  }) || null;
}

function displaySize(size, product) {
  if (!size) return '';
  if (product && !isShirt(product)) return String(size);
  const entry = findShirtEntry(size);
  return entry ? entry.display : String(size);
}

function canonicalSize(size, product) {
  if (!size) return '';
  if (product && !isShirt(product)) return String(size).trim();
  const entry = findShirtEntry(size);
  return entry ? entry.canonical : String(size).trim();
}

function numericDxfSize(size, product) {
  if (!size) return '';
  if (product && !isShirt(product)) return String(size).trim();
  const entry = findShirtEntry(size);
  return entry ? entry.numeric : String(size).trim();
}

function canonicalizeSizes(sizes, product) {
  if (!Array.isArray(sizes)) return [];
  const result = [];
  const seen = new Set();
  for (const s of sizes) {
    const c = canonicalSize(s, product);
    if (c && !seen.has(c.toLowerCase())) {
      seen.add(c.toLowerCase());
      result.push(c);
    }
  }
  return result;
}

function isSizeMatch(entrySize, commercialSize, format, product) {
  const normEntry = normalizeInput(entrySize);
  const normComm = normalizeInput(commercialSize);
  if (!normEntry || !normComm) return false;

  // Exact direct match always passes
  if (normEntry.toLowerCase() === normComm.toLowerCase()) return true;

  if (product && !isShirt(product)) {
    return false;
  }

  const commEntry = findShirtEntry(normComm);
  if (!commEntry) return false;

  const fileEntry = findShirtEntry(normEntry);

  // If the file mapping is identified as the same shirt dual size entry
  if (fileEntry && fileEntry.canonical === commEntry.canonical) {
    return true;
  }

  // Exact numeric DXF matching
  if (format === 'dxf') {
    if (normEntry === commEntry.numeric) return true;
  }

  // Check aliases
  if (commEntry.aliases.some(a => a.toLowerCase() === normEntry.toLowerCase())) {
    return true;
  }

  return false;
}

function isValidSizeForProduct(size, availableSizes, product) {
  if (!size) return false;
  const avail = Array.isArray(availableSizes) ? availableSizes : [];
  if (avail.includes(size)) return true;
  if (!isShirt(product)) return false;

  const canon = canonicalSize(size, product);
  return avail.some(a => canonicalSize(a, product) === canon);
}

module.exports = {
  SHIRT_DUAL_SIZES,
  ALL_SHIRT_CANONICAL_SIZES,
  isShirt,
  findShirtEntry,
  displaySize,
  canonicalSize,
  numericDxfSize,
  canonicalizeSizes,
  isSizeMatch,
  isValidSizeForProduct
};
