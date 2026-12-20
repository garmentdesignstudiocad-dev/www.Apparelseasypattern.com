const slots = [
  ['digital_1', 'Digital Soft Copy - Image 1', 'soft_copy_bundle_cad.jpg'],
  ['digital_2', 'Digital Soft Copy - Image 2', 'soft_copy_bundle_roll.jpg'],
  ['measurement', 'Measurement Chart - Image 3', 'measurement_chart.jpg'],
  ['tech_pack', 'Basic Construction Tech Pack - Image 4', 'tech_pack.jpg'],
  ['physical', 'Physical Pattern - Hard Copy Illustration (Image 5)', 'img5_pattern_hard.jpg'],
  ['physical_2', 'Physical Pattern - Full-Scale Hard Copy (Optional)', ''],
  ['mini_marker', 'Mini Marker - Cutting Layout Illustration (Image 6)', 'img6_mini_marker.jpg'],
  ['optimized_marker', 'Conception / Optimized Mini Marker Illustration (Optional)', ''],
  ['trial', 'Trial Fit Sample - Image 7', 'trial_fit_sample.jpg']
];

const slotDetails = {
  digital_1: { section: 'Soft Copy Bundle — CAD Tiled Sheet' },
  digital_2: { section: 'Soft Copy Bundle — Plotter Roll' },
  measurement: { section: 'Spec Sheet / Measurement Chart' },
  tech_pack: { section: 'Basic Construction Tech Pack' },
  physical: { section: 'Pattern Hard Copy — Printed Set' },
  physical_2: { section: 'Pattern Hard Copy — Full-Scale Pattern' },
  mini_marker: { section: 'Fabric Consumption Mini Marker' },
  optimized_marker: { section: 'Customize Markers (Stripe / Check)' },
  trial: { section: 'Trial Fit Sample' }
};

const staticOptionFiles = new Set([
  ...slots.map(([, , fallback]) => fallback).filter(Boolean),
  'img1_soft_cad.jpg',
  'img2_soft_roll.jpg',
  'img3_measurement.jpg',
  'img4_tech_pack.jpg',
  'img7_trial_sample.jpg'
]);

function normalizeUrl(url) {
  if (typeof url !== 'string') return '';
  const clean = url.trim().split(/[?#]/)[0];
  if (!clean || clean.includes('..')) return '';
  if (/^\/uploads\/products\/[a-f0-9-]{36}\.(jpe?g|png|webp)$/i.test(clean)) return clean;
  if (clean.startsWith('/images/options/') && staticOptionFiles.has(clean.slice('/images/options/'.length))) return clean;
  return '';
}

function isCustomUpload(url) {
  return /^\/uploads\/products\/[a-f0-9-]{36}\.(jpe?g|png|webp)$/i.test(normalizeUrl(url));
}

function mergeOptionImages(published, draft) {
  const hasPublished = Boolean(published && typeof published === 'object' && !Array.isArray(published));
  const hasDraft = Boolean(draft && typeof draft === 'object' && !Array.isArray(draft));
  if (!hasPublished && !hasDraft) return undefined;
  return { ...(hasPublished ? published : {}), ...(hasDraft ? draft : {}) };
}

function versionedUrl(url, product = {}) {
  const clean = normalizeUrl(url);
  if (!clean) return '';
  if (!isCustomUpload(clean)) return clean;
  const rawTime = product?.updatedAt ? new Date(product.updatedAt).getTime() : 0;
  return Number.isFinite(rawTime) && rawTime > 0 ? `${clean}?v=${rawTime}` : clean;
}

function resolve(product = {}) {
  return Object.fromEntries(slots.map(([key,,fallback]) => {
    const value = product?.option_images?.[key];
    const url = (value === undefined || value === null) ? (fallback ? '/images/options/' + fallback : '') : value;
    return [key, normalizeUrl(url)];
  }));
}
function collect(product, body, files) {
  const result = resolve(product);
  for (const [key] of slots) {
    const file = files['option_image_' + key]?.[0];
    if (file) result[key] = require('../middleware/productMediaUpload').publicMediaUrl(file);
    else if (['on', '1', true].includes(body['remove_option_image_' + key])) result[key] = '';
  }
  return result;
}
module.exports = {slots, slotDetails, resolve, collect, normalizeUrl, isCustomUpload, mergeOptionImages, versionedUrl};
